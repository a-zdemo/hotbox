import { render, screen, waitFor, act, renderHook } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, title, input, select, date, shipment, hub, user, failure } from './fixtures';
import Navbar from '../components/Navbar';
import RiderLookup from '../components/RiderLookup';
import useReports from '../components/operations/useReports';
import useSettings from '../components/operations/useSettings';
import useClaims from '../components/enterprise/useClaims';
import EnterprisePortal from '../components/EnterprisePortal';

it('switches roles with desktop and compact navigation and signs out', () => {
  const props = { activeRole:'customer', setActiveRole:vi.fn(), onOpenLogin:vi.fn(), onOpenRegister:vi.fn(),
    walletBalance:200, onLogout:vi.fn(), onRefresh:vi.fn() };
  const { rerender } = render(<Navbar {...props} />);
  click(button('Sign In'));
  click(button('Register'));
  expect(props.onOpenLogin).toHaveBeenCalledOnce();
  expect(props.onOpenRegister).toHaveBeenCalledOnce();
  click(button(/Hub Host App/));
  select(0,'rider');
  expect(props.setActiveRole.mock.calls).toEqual([['hub_owner'],['rider']]);
  rerender(<Navbar {...props} currentUser={user} />);
  click(title('Refresh Data'));
  click(title('Sign Out'));
  expect(props.onRefresh).toHaveBeenCalledOnce();
  expect(props.onLogout).toHaveBeenCalledOnce();
});
it('resolves a verified address, a forwarded box, and a missing delivery address', async () => {
  const toast = vi.fn();
  const { sent } = mockApi(path => path.includes('MISSING') ? failure('No match') : path.includes('MOVED') ?
    { input:'moved', inputType:'DIGITAL_P_O_BOX', reason:'Moved house', hierarchy:hub,
      relocatedMatches:[{ name:user.name, forwardingAddress:hub.address, forwardingPostcode:hub.postcode }] } :
    { input:hub.postcode, residents:[{ ...user, digitalBoxNumber:'BOX1', isGroundTruthVerified:true, deliveryAddress:{ fullAddress:hub.address, postcode:hub.postcode } }] });
  render(<RiderLookup showToast={toast} />);
  const search = code => {
    input(/Digital P.O. Box/,code);
    click(button(/Resolve Address/));
  };
  search(user.postcode);
  click(await screen.findByTitle('Copy delivery address'));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining(hub.address));
  search('moved');
  await sent(/lookup\?code=moved/i);
  await screen.findByText(/Postcode is valid/);
  search('missing');
  await waitFor(() => expect(toast).toHaveBeenCalledWith('No match','error'));
});
it('exports four different report scopes and filters their underlying records', async () => {
  const site = { state:'FCT', lga:'AMAC' };
  mockApi(() => ({
    delivery_sla_report:{ service_breakdown:[shipment], recent_sla_records:[{ ...shipment, destination_hub:hub.name, sla_status:'ON_TIME' }] },
    financial_settlement_report:{ partner_settlements:[{ partner_name:'Vendor', partner_type:'HUB', settlement_status:'PAID' }] },
    hub_capacity_report:{ hubs_capacity_table:[{ ...site, hub_name:hub.name }] },
    postcode_coverage_report:{ regional_coverage_table:[{ ...site, adoption_tier:'Core' }] } }));
  const { result } = renderHook(useReports);
  await waitFor(() => expect(result.current.filteredHubs).toHaveLength(1));
  for (const tab of ['speed','finance','hubs','coverage']) {
    act(() => result.current.setActiveTab(tab));
    result.current.exportActiveReportCSV();
  }
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(4);
  act(() => result.current.setFilterTier('Core'));
  expect(result.current.filteredPostcodes).toHaveLength(1);
  expect(result.current.filteredSettlements).toHaveLength(0);
  act(() => result.current.setSearchQuery('absent'));
  expect(result.current.filteredSlaRecords).toHaveLength(0);
  expect(result.current.filteredPostcodes).toHaveLength(0);
  expect(result.current.filteredHubs).toHaveLength(0);
});
it.each([true,false])('reverts pricing edits and requires a reason to save (accepted %s)', async success => {
  const { sent, requests } = mockApi((path,body) => body && !success ? failure('Rejected') :
    { settings:{ pricing_matrix:{ value:{ small:100 } } } });
  const { result } = renderHook(useSettings);
  await waitFor(() => expect(result.current.formSettings.pricing_matrix).toBeDefined());
  act(() => result.current.updateField('pricing_matrix','rates.small',200));
  expect(result.current.hasChangesInTab('pricing')).toBe(true);
  act(() => result.current.handleRevertTab());
  expect(result.current.hasChangesInTab('pricing')).toBe(false);
  act(() => result.current.updateField('pricing_matrix','small',300));
  await act(() => result.current.handleConfirmSave());
  expect(result.current.reasonError).toMatch(/reason/);
  expect(requests.every(r => r.method === 'GET')).toBe(true);
  act(() => result.current.setAdminReason('Pricing revision'));
  await act(() => result.current.handleConfirmSave());
  await sent('operations/settings',{ setting_key:'pricing_matrix', setting_value:{ small:300 }, reason:'Pricing revision' },'PUT');
  if (success) expect(result.current.successMessage).toMatch(/updated/);
  else expect(result.current.reasonError).toBe('Rejected');
});
it('validates a corporate claim before requesting arbitration', async () => {
  const { requests } = mockApi(() => failure('Already claimed'));
  const { result } = renderHook(useClaims);
  const submit = async (changes, error) => {
    act(() => result.current.setNewClaimForm(prev => ({ ...prev, ...changes })));
    await act(() => result.current.handleSubmitClaim({ preventDefault:vi.fn() }));
    expect(result.current.claimSubmitError).toMatch(error);
  };
  await submit({},/shipment/);
  await submit({ shipmentId:shipment.id, claimAmountNgn:0 },/amount/);
  await submit({ claimAmountNgn:300 },/description/);
  expect(requests).toHaveLength(0);
  await submit({ description:'Lost at origin hub' },/Already claimed/);
  expect(requests).toHaveLength(1);
});
it('filters a manifest, exports its parcels and submits a bulk dispatch', async () => {
  vi.stubGlobal('open',vi.fn());
  const { sent } = mockApi(() => ({ manifests:[{ id:'m1', manifest_code:'MAN1', created_at:date, status:'IN_TRANSIT', parcel_count:1 }],
    shipments:[shipment], total:1, page:1, totalPages:2, batchId:'BATCH1', totalProcessed:5, sampleTracking:shipment.tracking_code }));
  render(<EnterprisePortal activeNav="shipments" />);
  click(await screen.findByText('Filter Parcels'));
  await sent(/manifestId=m1/);
  click(title('Download Manifest CSV'));
  expect(window.open).toHaveBeenCalledWith('/api/v1/enterprise/manifests/m1/export','_blank');
  input(/Search tracking/,'HB');
  click(button('Search'));
  await sent(/search=HB/);
  click(button(/Clear Manifest Filter/));
  click(button(/Execute Bulk Dispatch/));
  await sent('enterprise/shipments/bulk',{ count:5 });
  expect(await screen.findByText('BATCH1')).toBeVisible();
});
