import { render, screen, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, title, change, input, select, date, shipment, hub, user, failure } from './fixtures';
import RiderManagement from '../components/RiderManagement';
import VerificationQueue from '../components/VerificationQueue';
import ShipmentManagement from '../components/ShipmentManagement';
import ShipmentDossierModal from '../components/ShipmentDossierModal';

const riders = ['van','truck','bicycle','motorcycle'].map((vehicle_type, i) => ({
  ...user, id: 'rider-' + i, name: 'Courier ' + i, vehicle_type, plate_number: 'HB-' + i,
  is_active: i !== 2, is_available: i < 2, status: ['verified','verified','suspended','pending'][i],
  active_shipment_code: i === 1 ? shipment.tracking_code : null, company_name: i ? 'Express' : null,
  operational_postcodes: i ? [] : [user.postcode, 'AB', 'CD'], drivers_license_no: 'Licence-' + i
}));
const fleet = { riders, companies: [{ id: 'carrier', name: 'Express' }], counts: { total: 4 } };

it('inspects fleet records and assigns an unclaimed job to an available courier', async () => {
  const { sent } = mockApi(path => path.includes('active-shipments') ? { shipments: [shipment] } :
    path.includes('assign-shipment') ? { message: 'Assignment complete' } : fleet);
  const open = vi.fn();
  render(<RiderManagement onSelectShipment={open} />);
  await screen.findByText('Courier 0');
  click(title('Inspect Active Parcel Custody'));
  expect(open).toHaveBeenCalledWith('HB-9001');
  click(title('Copy Tracking ID'));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('HB-9001');
  click(title('Inspect Courier Profile'));
  expect(screen.getByText(/Regulatory Track B Identity Record/)).toBeVisible();
  click(button('Close'));
  click(title('Manual Dispatch Assignment'));
  click(await screen.findByText('Assign'));
  await sent('operations/riders/rider-0/assign-shipment', { shipmentId: shipment.id });
  expect(await screen.findByText('Assignment complete')).toBeVisible();
});
it('requires confirmation for a suspension, supports reinstatement and fleet filters', async () => {
  const { sent, requests } = mockApi(path => path.includes('toggle-status') ? { message: 'Status updated' } : fleet);
  render(<RiderManagement />);
  await screen.findByText('Courier 2');
  confirm.mockReturnValueOnce(false);
  click(title('Suspend Courier'));
  expect(requests.some(r => r.path.includes('toggle-status'))).toBe(false);
  click(title('Suspend Courier'));
  await sent('operations/riders/rider-0/toggle-status', { action: 'suspend' });
  await screen.findByText('Status updated');
  click(title('Reinstate Courier'));
  await sent('operations/riders/rider-2/toggle-status', { action: 'reinstate' });
  click(title(/Export courier/));
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  click(title('Refresh fleet feed'));
  click(screen.getByText('Online / Ready'));
  input(/Search Courier/, 'Test');
  select(0, 'van');
  select(1, 'carrier');
  await sent(/riders\?status=ONLINE&search=Test&vehicle_type=van&courier_id=carrier/);
  click(button(/Reset/));
  expect(screen.getByPlaceholderText(/Search Courier/)).toHaveValue('');
});
const records = ['PROOF_OF_ADDRESS','DRIVERS_LICENSE','CAC_CERTIFICATE','NIN','PHYSICAL_INSPECTION_REPORT','HUB_SPACE_PHOTOS','SECURITY_DEPOSIT','COURIER_LICENCE','VEHICLE_ROADWORTHINESS','OTHER','NIN'].map((document_type, i) => ({
  id: 'doc-' + i, submitted_at: date, document_type, applicant_name: 'Applicant ' + i, applicant_phone: user.phone,
  document_number: 'REF' + i, entity_type: 'rider', status: i === 1 ? 'APPROVED' : i === 2 ? 'REJECTED' : 'PENDING',
  track: ['TRACK_A_ADDRESS','TRACK_B_REGULATORY','TRACK_C_ACCREDITATION'][i % 3],
  field_reported_at: date, lat: 9, lng: 7, accuracy_m: 10, hub_address: hub.address, hub_postcode: user.postcode,
  document_url: 'https://example.invalid/document.pdf', reviewer_name: 'Reviewer', reviewer_notes: 'Visited'
}));
it.each(['APPROVED','REJECTED'])('sends the %s decision with the correct evidence and notes', async status => {
  const { sent } = mockApi(() => ({ records, counts: { total: 11 } }));
  render(<VerificationQueue />);
  await screen.findByText('Applicant 0');
  click(title(/Inspect document/));
  let rejectionReason = null;
  if (status === 'APPROVED') {
    input(/Verified against/, 'Checked');
    click(button('Approve & Activate Partner'));
  } else {
    click(button('Reject Document'));
    const reasons = screen.getByRole('combobox');
    rejectionReason = reasons.options[1].value;
    change(reasons, rejectionReason);
    input(/Explain what/, 'Checked');
    click(screen.getAllByRole('button', { name: 'Reject Document' }).at(-1));
  }
  await sent('verification/review/doc-0', { status, notes: 'Checked', rejectionReason });
  await waitFor(() => expect(screen.queryByText('Verification Decision')).not.toBeInTheDocument());
});
it('filters accreditation reviews and exports the visible queue', async () => {
  const { sent } = mockApi(() => ({ records, success: true }));
  render(<VerificationQueue />);
  await screen.findByText('Applicant 0');
  click(title(/Export KYC/));
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  click(title(/Inspect document/, 1));
  click(button('Close'));
  click(title(/Refresh verification/));
  click(button(/All Documents/));
  click(button(/Hub Inspections/));
  input(/Search by Applicant/, 'Shop');
  await sent(/queue\?track=TRACK_C_ACCREDITATION&search=Shop/);
  click(button(/Reset Filters/));
  expect(screen.getByPlaceholderText(/Search by Applicant/)).toHaveValue('');
});
const shipments = ['DOOR_TO_HUB','DOOR_TO_DOOR','HUB_TO_DOOR','HUB_TO_HUB','OTHER','HUB_TO_HUB'].map((service_type, i) => ({
  ...shipment, service_type, id: 'p'+i, tracking_code: 'TRACK-'+i, rider_name: i ? 'Courier' : null,
  status: i ? 'IN_TRANSIT' : 'BOOKED', assigned_bay_code: i ? null : 'A1'
}));
it('opens the selected waybill, copies a code, filters by service and exports', async () => {
  const { sent } = mockApi(() => ({ shipments, hubs: [hub], counts: { total: 6 } }));
  const open = vi.fn(), book = vi.fn();
  render(<ShipmentManagement onSelectShipment={open} onNewShipment={book} />);
  await screen.findByText('TRACK-0');
  click(title('Copy Tracking ID'));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('TRACK-0');
  expect(open).not.toHaveBeenCalled();
  click(title('Open full shipment dossier', 1));
  expect(open).toHaveBeenCalledWith('TRACK-1');
  click(title(/Book a new/));
  expect(book).toHaveBeenCalledOnce();
  click(title('Refresh shipment feed'));
  select(0,'DOOR_TO_HUB');
  expect(screen.queryByText('TRACK-1')).not.toBeInTheDocument();
  click(title(/Export filtered/));
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  input(/Search by Tracking/, 'TRACK');
  select(1,hub.id);
  await sent(/active-shipments\?search=TRACK&hub_id=hub-1/);
  click(button(/Reset Filters/));
  await waitFor(() => expect(screen.getByText('TRACK-1')).toBeVisible());
});
it.each([RiderManagement, ShipmentManagement])('recovers a failed ledger after retry', async Component => {
  let down = true;
  mockApi(() => down ? failure('Feed unavailable') : { ...fleet, shipments });
  render(<Component />);
  await screen.findByText(/Feed unavailable/);
  down = false;
  click(button(/Retry/));
  await waitFor(() => expect(screen.getByText(Component === RiderManagement ? 'Courier 0' : 'TRACK-0')).toBeVisible());
});
const details = { shipment: { ...shipment, assigned_bay_id: 'b1', bay_code: 'A1' },
  timeline: ['SUBMITTED','HUB_INTAKE'].map(handover_type => ({ handover_type, actor_name: user.name, actor_role: 'rider', lat: 9, lng: 7, created_at: date })),
  availableBays: [{ id: 'b2', bay_code: 'B2' }] };
it.each([true,false])('reports the outcome of shipment interventions (success %s)', async success => {
  const { sent } = mockApi(path => path.includes('/track/') ? details : success ? { message: 'Updated' } : failure('Denied'));
  const done = vi.fn(), close = vi.fn();
  render(<ShipmentDossierModal isOpen onClose={close} trackingCode="HB-9001" onActionSuccess={done} />);
  await screen.findByText('Dispatch OTP via SMS');
  click(title('Copy Tracking ID'));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('HB-9001');
  click(screen.getByText('Dispatch OTP via SMS'));
  await sent('shipments/parcel-1/resend-otp');
  click(screen.getByText('Flag Exception Hold'));
  input(/Hold Reason/, 'Damaged');
  click(button('Confirm Hold'));
  await sent('shipments/parcel-1/flag-exception', { reason: 'Damaged' });
  select(0, 'b2');
  await sent('shipments/parcel-1/reassign-bay', { bayId: 'b2', bayCode: 'B2' });
  if (success) await waitFor(() => expect(done).toHaveBeenCalledTimes(3));
  else {
    expect(await screen.findByText(/Denied/)).toBeVisible();
    expect(done).not.toHaveBeenCalled();
  }
  click(button('Close Dossier'));
  expect(close).toHaveBeenCalledOnce();
});
