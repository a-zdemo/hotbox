import { render, screen, fireEvent, waitFor, act, renderHook } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, title, change, input, date, shipment, hub, user, failure } from './fixtures';
import BookingModal from '../components/BookingModal';
import CustomerDashboard from '../components/CustomerDashboard';
import { useDiscovery } from '../components/customer/useDiscovery';
import { useProfileSettings } from '../components/customer/useProfileSettings';

const customer = { ...user, role: 'customer' };
const depot = { ...hub, business_name: hub.name, distanceKm: 0.4, neighbourhood:'Wuse', rating:4.4, capacity:50, current_load:5 };
const hubs = [depot, { ...depot, id:'east', distanceKm:3, rating:5, business_name:'Eastern Depot' }];
const location = { ...hub, hasVerifiedPostcode:true, full_address:hub.address, ndaps_code:user.postcode, data:{ ...hub, coordinates:hub } };
const saved = { ...hub, street_address:hub.address, contact_name:'Test home', address_type:'HOME' };
const claim = { id:'loss', claim_type:'DAMAGE', description:'Damaged box', status:'SUBMITTED', claim_amount_ngn:2500, created_at:date, tracking_code:shipment.tracking_code };
const parcels = ['BOOKED','STORED_IN_BAY'].map((status,i) => ({ ...shipment, is_sender:true, status, id:'booking'+i, tracking_code:'BILL'+i }));
function respond(path) {
  if (path.includes('postcodes/')) return location;
  return { hubs, user:customer, wallet:{ balance:35000 }, priceNgn:3500, shipment, shipments:parcels, addresses:[saved],
    claims:[claim], tickets:[{ id:'t1', subject:'Existing ticket', status:'OPEN', category:'DELIVERY', created_at:date }], message:'Updated' };
}
function dashboard(activeNav) {
  const api = mockApi(respond);
  render(<CustomerDashboard activeNav={activeNav} currentUser={customer} setActiveNav={vi.fn()} />);
  return api;
}
it.each([true,false])('reviews a multi-parcel booking and handles acceptance=%s', async success => {
  const done = vi.fn();
  const { sent } = mockApi(path => !success && path === 'shipments/book' ? failure('Slot closed') : respond(path));
  render(<BookingModal isOpen hubs={hubs} onClose={vi.fn()} currentUser={customer}
    prefilledRecipient={{ name:'Recipient', phone:'08000000002', postcode:user.postcode }} onBookSuccess={done} />);
  await waitFor(() => expect(button(/Continue to Destination/)).toBeEnabled());
  click(button(/Continue to Destination/));
  input(/ngozi/, 'parcel@example.invalid');
  click(button(/Continue to Package/));
  input(/Legal documents/, 'Books');
  input('25000', '8000');
  click(screen.getByRole('checkbox'));
  click(button('Add one parcel'));
  click(button('Remove one parcel'));
  click(button('Add one parcel'));
  click(button(/Review & Confirm/));
  click(button(/Confirm & Book Dispatch/));
  await sent(/shipments\/quote\?.*quantity=2/);
  await sent('shipments/book', { quantity:2, packageDescription:'Books [FRAGILE]', declaredValueNgn:8000,
    recipientEmail:'parcel@example.invalid', destinationHubId:hub.id, senderAddressText:hub.address });
  if (success) {
    await waitFor(() => expect(done).toHaveBeenCalledWith(shipment));
    click(button(/Print Waybill/));
    expect(print).toHaveBeenCalled();
  } else {
    expect(await screen.findByText(/Slot closed/)).toBeVisible();
    expect(done).not.toHaveBeenCalled();
  }
});
it('finds nearby hubs and saves a preferred drop-off before booking', async () => {
  const { sent } = dashboard('nearby_hubs');
  input('Street or postcode', user.postcode);
  click(button(/Find/));
  await screen.findAllByText(hub.name);
  click(title('Save preferred hub'));
  await sent('customer/saved-hubs/hub-1', { label:hub.name });
  click(button(/Closest/));
  expect(button(/Top Rated/)).toBeVisible();
  click(screen.getAllByText('Drop-off Here')[0]);
  expect(await screen.findByRole('dialog')).toBeVisible();
});
it('cancels only the booked parcel and requests a return for one in storage', async () => {
  const { sent } = dashboard('tracking');
  click(await screen.findByText(/Cancel Shipment & Refund/));
  await sent('customer/shipments/booking0/cancel');
  click(await screen.findByText(/Request Return to Origin/));
  await sent('customer/shipments/booking1/return');
});
it('updates an open claim, cancels it and sends a support ticket', async () => {
  const { sent } = dashboard('claims');
  click(await screen.findByTitle(/Update claim/));
  input(/Describe damage, condition/, 'New description of damage');
  click(button('Save Claim Updates'));
  await sent('customer/claims/loss', { description:'New description of damage' });
  click(await screen.findByTitle(/Cancel this claim/));
  await sent('customer/claims/loss/cancel');
  click(await screen.findByText(/New Support Ticket/));
  input(/Enquiry regarding/, 'Where is my parcel?');
  input(/Describe your issue/, 'Parcel is late. Can you help?');
  click(button('Submit Support Ticket'));
  await sent('customer/tickets', { subject:'Where is my parcel?' });
  click(await screen.findByText(/File Claim/));
  input(/Describe damage, delay/, 'Damaged at the delivery hub');
  fireEvent.submit(screen.getByPlaceholderText(/Describe damage, delay/).form);
  await sent('customer/claims', { description:'Damaged at the delivery hub' });
});
it('looks up a postcode before saving an address', async () => {
  const { sent } = dashboard('addresses');
  click(await screen.findByText(/Add Address/));
  input(/Plot 112/,hub.address);
  input(/FC-01-A03/, '900001');
  await sent(/lookup\?code=900001/);
  fireEvent.submit(screen.getByPlaceholderText(/Plot 112/).form);
  await sent('customer/addresses',{ postcode:'900001' });
});

function options() {
  return { currentUser:customer, profile:customer, setProfile:vi.fn(), showToast:vi.fn(), getAuthHeaders:() => ({}),
    fetchCustomerData:vi.fn(), setBookingPrefill:vi.fn(), setIsBookingOpen:vi.fn(), setPostcode:vi.fn(), setCoords:vi.fn(),
    coords:hub, postcode:user.postcode };
}
it.each(['sender','recipient'])('resolves %s from autocomplete, manual searches and saved addresses', async mode => {
  const props = options();
  mockApi(path => path.includes('autocomplete') ? { suggestions:[hub] } :
    path.endsWith('missing') ? { message:'Unknown street' } : respond(path));
  const { result } = renderHook(() => useDiscovery(props));
  const call = (name,...args) => act(async () => { await result.current[name](...args); });
  await call('handleSwitchHubMode',mode);
  await call('handleQueryChange','a',mode);
  await call('handleQueryChange','Main',mode);
  expect(result.current.suggestions).toEqual([hub]);
  await call('handleSelectSuggestion',hub,mode);
  expect(result.current.selectedHub.id).toBe(hub.id);
  await call('handleResolveAndSearch','missing',mode);
  await call('handleResolveAndSearch','Main',mode);
  await call('handleSelectQuickLocation',saved,mode);
  await call('handleSwitchHubMode',mode);
  await call('fetchHubs');
  expect(result.current.activeLocation.postcode).toBe(user.postcode);
  await call('handleBookWithHub',depot);
  expect(props.setIsBookingOpen).toHaveBeenCalledWith(true);
  expect(props.setBookingPrefill.mock.calls[0][0].recipient.hubId).toBe(hub.id);
});
it.each([true,false])('handles profile and notification updates (accepted %s)', async success => {
  const props = options();
  const { sent } = mockApi(path => success ? respond(path) : failure('Blocked'));
  const { result } = renderHook(() => useProfileSettings(props));
  const call = (name,...args) => act(async () => { await result.current[name](...args); });
  await call('handlePostcodeChange','9');
  await call('handlePostcodeChange','900001');
  await call('handleSelectQuickRelocation', user.postcode);
  await call('handleToggleNotification','email',true);
  await sent('customer/notification-preferences',{ email:true });
  await call('handleTestRerouteAlert');
  await call('handleToggleLocationPrivacy',false);
  await sent('customer/profile',{ privacy_settings:expect.objectContaining({ shareLocation:false }) });
  await call('handleCopyId',user.id);
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(user.id);
  await call('handleSaveProfile',{ preventDefault:vi.fn() });
  if (success) expect(props.setProfile).toHaveBeenCalledWith(customer);
  else expect(props.showToast).toHaveBeenCalledWith('Blocked','error');
});

it.each(['on','off','denied','rejected'])('keeps privacy settings consistent when location is %s', async mode => {
  const props = options();
  props.profile = { ...customer, privacy_settings:{ shareLocation:true, coords:{ lat:1, lng:2 } } };
  const { requests } = mockApi(() => mode === 'rejected' ? failure() : {});
  const { result } = renderHook(() => useProfileSettings(props));
  Object.defineProperty(navigator, 'geolocation', { configurable:true, value:{
    getCurrentPosition: (resolve,reject) => mode === 'denied' ? reject(new Error('Denied')) :
      resolve({ coords:{ latitude:9, longitude:7 } })
  } });
  try {
    await act(() => result.current.handleToggleLocationPrivacy(mode !== 'off'));
    expect(result.current.geoLoading).toBe(false);
    if (mode === 'denied' || mode === 'rejected') {
      expect(props.setCoords).not.toHaveBeenCalled();
      expect(props.setProfile).not.toHaveBeenCalled();
      expect(props.showToast).toHaveBeenCalledWith(expect.any(String),'error');
      expect(requests.length).toBe(mode === 'denied' ? 0 : 1);
    } else {
      const privacy = requests[0].body.privacy_settings;
      expect(privacy.shareLocation).toBe(mode === 'on');
      if (mode === 'on') expect(privacy.coords).toEqual({ lat:9,lng:7 });
      else expect(privacy).not.toHaveProperty('coords');
      expect(props.setProfile.mock.calls[0][0](props.profile).privacy_settings).toEqual(privacy);
    }
  } finally {
    delete navigator.geolocation;
  }
});
it('keeps the last saved alert preferences if the server declines a change', async () => {
  const props = options();
  mockApi(() => failure());
  const { result } = renderHook(() => useProfileSettings(props));
  await act(() => result.current.handleToggleNotification('sms',true));
  expect(props.setProfile).not.toHaveBeenCalled();
  expect(props.showToast).toHaveBeenCalledWith('Failed to update preferences','error');
  expect(result.current.savingPreferences).toBe(false);
});
