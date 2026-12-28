import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { it, expect } from 'vitest';
import { mockApi, button, click, title, input, select, date, shipment, hub, user, failure } from './fixtures';
import App from '../App';
import TopHeader from '../components/TopHeader';
import OperationsTower from '../components/OperationsTower';
import ShipmentTracker from '../components/ShipmentTracker';
import { afterEach } from 'vitest';

afterEach(() => history.replaceState(null, '', '/'));
const operator = { ...user, portal: 'operations' };
function respond(path) {
  if (path === 'auth/me' || path === 'auth/login') return { user: operator, wallet: { balance: 100 } };
  if (path === 'notifications') return { unreadCount: 1, notifications: [
    { id: '1', type: 'SHIPMENT_UPDATE', title: 'Collection ready', message: 'Bring ID', created_at: date },
    { id: '2', type: 'OTHER', title: 'Previous notice', created_at: date, is_read: true }] };
  if (path.startsWith('operations/stats')) return { recentShipments: [shipment], capacityAlerts: [{ business_name: 'Busy hub', current_load: 9, capacity: 10 }] };
  if (path.startsWith('shipments/track')) return { shipment };
  return { hubs: [hub] };
}
it('restores an operator, switches reporting periods, opens a dossier and follows mobile navigation', async () => {
  localStorage.setItem('hotbox_active_portal', 'operations');
  localStorage.setItem('hotbox_token', 'obsolete');
  const { sent } = mockApi(respond);
  render(<App />);
  await screen.findByText('Busy hub');
  expect(localStorage.getItem('hotbox_token')).toBeNull();
  click(title(/Refresh live/));
  click(button(/Today/));
  click(screen.getByText('Yesterday'));
  await sent('operations/stats?timeframe=yesterday');
  click(await screen.findByTitle(/Open Chain-of-Custody/));
  await sent('shipments/track/HB-9001');
  click(await screen.findByText('Close Dossier'));
  input(/Search shipment ID/, ' HB-9001 ');
  click(title('Search Shipment Dossier'));
  click(await screen.findByText('Close Dossier'));
});
it('uses mobile navigation and opens the booking dialog from the ledger', async () => {
  mockApi(respond);
  render(<App />);
  await screen.findByText('Busy hub');
  click(button('Open Navigation Menu'));
  click(button('Close menu'));
  click(button('Applications'));
  expect(button('Applications')).toHaveAttribute('aria-expanded','false');
  click(button('Applications'));
  click(title('Open nationwide shipment ledger'));
  await screen.findByText('Shipment Operations');
  click(title('Book a new consignment'));
  expect(await screen.findByText('Send a Parcel')).toBeVisible();
});
it('retries an unavailable session, marks inbox read and retains the session when sign-out fails', async () => {
  let offline = true, rejectLogout = true;
  const { sent } = mockApi(path => (offline || (path === 'auth/logout' && rejectLogout)) ? failure() : respond(path));
  render(<App />);
  await screen.findByText('Retry');
  offline = false;
  click(button('Retry'));
  await screen.findByText('Busy hub');
  click(title(/Customer & System/));
  expect(await screen.findByText('Collection ready')).toBeVisible();
  click(screen.getByText('Mark all read'));
  await sent('notifications/mark-all-read', null, 'PUT');
  await waitFor(() => expect(screen.queryByText('Mark all read')).not.toBeInTheDocument());
  fireEvent.mouseDown(document.body);
  expect(screen.queryByText('Collection ready')).not.toBeInTheDocument();
  click(title('Sign Out'));
  await screen.findByText(/Could not sign out/);
  rejectLogout = false;
  click(title('Sign Out'));
  expect(await screen.findByText('Welcome back')).toBeVisible();
});
it('signs in, changes portals, and removes protected content on session expiry', async () => {
  mockApi(path => path === 'auth/me' ? failure('Expired',401) : respond(path));
  render(<App />);
  await screen.findByText('Welcome back');
  input(/you@email/,user.email);
  input('Your password', crypto.randomUUID());
  click(button('Sign in'));
  await screen.findByText('Busy hub');
  click(button('Operations'));
  click(button(/Enterprise B2B/));
  expect(localStorage.getItem('hotbox_active_portal')).toBe('enterprise');
  act(() => window.dispatchEvent(new CustomEvent('hotbox:unauthorized')));
  expect(screen.getByText('Welcome back')).toBeVisible();
  expect(screen.queryByTitle('Sign Out')).not.toBeInTheDocument();
});
it('prevents a restricted reviewer restoring the team management page', async () => {
  history.replaceState(null, '', '/?portal=operations&nav=team');
  mockApi(path => path === 'auth/me' ? { user: { ...operator, role: 'compliance_officer' } } : {});
  render(<App />);
  await screen.findByText('KYC Accreditation');
  expect(screen.queryByText('Team & Access')).not.toBeInTheDocument();
});
it('filters the national ledger by custody status', async () => {
  mockApi(() => ({ adoption: [{ state: 'FCT', lga: 'AMAC' }], shipments: [shipment, { ...shipment, id:'p2', tracking_code:'P2', status:'BOOKED' }] }));
  render(<OperationsTower />);
  await screen.findByText('AMAC');
  expect(screen.getByText('HB-9001')).toBeVisible();
  select(0,'BOOKED');
  expect(screen.queryByText('HB-9001')).not.toBeInTheDocument();
  expect(screen.getByText('P2')).toBeVisible();
});
it.each(['BOOKED','IN_TRANSIT_TO_HUB','STORED_IN_BAY','COLLECTED_AT_HUB','DELAYED'])('tracks %s and clears stale results on an invalid search', async status => {
  const { sent } = mockApi(path => path.includes('bad') ? failure('No match') : {
    shipment: { ...shipment, status, bay_code: 'A1' }, timeline: [{ handover_type: 'HUB_INTAKE', created_at: date }] });
  render(<ShipmentTracker />);
  click(screen.getByText('HBX-900241-4295'));
  await screen.findByText('HB-9001');
  input(/Enter tracking code/, 'bad/code');
  fireEvent.submit(screen.getByPlaceholderText(/Enter tracking code/).form);
  await sent('shipments/track/bad%2Fcode');
  await screen.findByText(/No match/);
  expect(screen.queryByText('HB-9001')).not.toBeInTheDocument();
});

it('preserves unread notifications on failure and allows a retry', async () => {
  let failed = true;
  mockApi(path => failed && path === 'notifications/mark-all-read' ? failure() : respond(path));
  render(<TopHeader currentUser={operator} activePortal="operations" activeNav="overview" searchQuery="" />);
  click(await screen.findByTitle(/Customer & System/));
  click(await screen.findByText('Mark all read'));
  await screen.findByText(/Could not mark notifications/);
  expect(screen.getByText('1 new')).toBeVisible();
  failed = false;
  click(button('Mark all read'));
  await waitFor(() => expect(screen.queryByText('1 new')).toBeNull());
  expect(screen.queryByText(/Could not mark notifications/)).toBeNull();
});
