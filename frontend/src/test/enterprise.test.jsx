import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, title, change, input, select, date, shipment, hub, user } from './fixtures';
import EnterprisePortal from '../components/EnterprisePortal';
const address = { id: 'addr1', contact_name: 'Depot manager', contact_email: user.email, address_type: 'WAREHOUSE',
  street_address: hub.address, postcode: hub.postcode, landmark: 'Library' };
const shipment2 = { ...shipment, id: 'parcel-2', tracking_code: 'HB-9002' };
const claims = ['SETTLED','UNDER_REVIEW','REJECTED'].map((status, i) => ({
  id: 'case'+i, tracking_code: 'CLAIM-'+i, status, claim_type: 'DAMAGE', created_at: date, claim_amount_ngn: 3200,
  resolution_amount_ngn: 3100, resolution_notes: 'Reviewed', resolved_at: date, evidence_urls: ['https://example.invalid/photo'] }));
const target = 'https://example.invalid/delivery';
const invoice = { id: 'inv1', invoice_number:'BILL-1', period_start: date, period_end: date, due_date: date, status:'PENDING',
  parcel_count: 2, total_amount_ngn: 3000, tax_vat_ngn: 200, subtotal_ngn: 2800, payment_reference: 'REF-1' };
const seats = [{ ...user, role: 'Manager' }];
function open(nav, handler, setActiveNav = vi.fn()) {
  const api = mockApi((path, body, method) => handler(path.replace('enterprise/',''), body, method));
  render(<EnterprisePortal activeNav={nav} setActiveNav={setActiveNav} />);
  return api;
}

it('inspects a claim and submits evidence against the selected parcel', async () => {
  const { sent } = open('claims', () => ({ claims, claim: claims[0], shipments: [shipment, shipment2], summary: {} }));
  await screen.findByText('CLAIM-0');
  click(screen.getAllByText('Inspect')[0]);
  click(await screen.findByText('Close Investigation'));
  click(screen.getByText('Submit B2B Claim'));
  const amount = await screen.findByPlaceholderText(/25000/);
  await screen.findByText(/HB-9002/);
  select(0,'parcel-2');
  change(amount,'3200.25');
  input(/Detailed statement/, 'Parcel arrived with broken seal');
  input(/One link per line/, 'https://example.invalid/photo');
  fireEvent.submit(amount.form);
  await sent('enterprise/claims', { claimAmountNgn:3200.25, shipmentId:'parcel-2', evidenceUrls:claims[0].evidence_urls }, 'POST');
  await screen.findByText(/B2B claim submitted/);
});
it('reviews invoice lines, exports the invoice and confirms remittance', async () => {
  vi.stubGlobal('open', vi.fn());
  const { sent, requests } = open('billing', () => ({ invoices:[invoice, { ...invoice, id:'inv2', status:'PAID', invoice_number:'BILL-2' }],
    invoice, summary:{ totalParcelsBilled: 2 }, lineItems:[{ description:'Door delivery', ratePerUnitNgn: 1400, quantity:2, totalNgn:2800 }] }));
  await screen.findByText('BILL-1');
  click(title(/View itemized/));
  await screen.findByText('Door delivery');
  click(button(/Download Reconciliation/));
  expect(window.open).toHaveBeenCalledWith('/api/v1/enterprise/invoices/inv1/export','_blank');
  click(button('Close'));
  confirm.mockReturnValueOnce(false);
  click(title(/Record corporate/));
  expect(requests.some(r => r.path.endsWith('/pay'))).toBe(false);
  click(title(/Record corporate/));
  await sent('enterprise/invoices/inv1/pay');
  expect(await screen.findByText(/settled successfully.*REF-1/)).toBeVisible();
});
it('inspects webhook deliveries, toggles a listener and registers a new endpoint', async () => {
  const { sent } = open('webhooks', () => ({
    webhooks:[{ id:'w1', target_url:target, is_active:true, events:['shipment.created'], created_at:date, secret_hash:'fixture-value' }],
    logs:[200,403,500].map((response_status,i) => ({ id:'log'+i, response_status, payload:{ tracking_code:'HB-9001' }, created_at:date, event_name:'shipment.created' })),
    message:'Ping sent', delivery:{ response_status:200 }, signingSecret:'test-only' }));
  click(await screen.findByTitle('Reveal Secret'));
  expect(title('Hide Secret')).toBeVisible();
  click(title('Hide Secret'));
  click(screen.getAllByText('View Payload')[0]);
  click(button('Close'));
  click(button(/Python/));
  click(button(/Node.js/));
  click(title(/Send an instant/));
  await sent('enterprise/webhooks/w1/test');
  click(title('Pause delivery pings'));
  await sent('enterprise/webhooks/w1/toggle');
  click(title('Delete endpoint permanently'));
  await sent('enterprise/webhooks/w1',null,'DELETE');
  click(button(/Register New Endpoint/));
  input(/api.yourdomain/, target);
  click(screen.getAllByRole('checkbox')[1]);
  fireEvent.submit(screen.getByPlaceholderText(/api.yourdomain/).form);
  await sent('enterprise/webhooks', { targetUrl:target },'POST');
});
it('creates a sandbox key with explicit scopes and confirms revocation and deletion', async () => {
  const { sent } = open('api_keys', () => ({ account:{}, apiKeys:[
    { id:'key1', name:'Connector', key_prefix:'demo', created_at:date },
    { id:'key2', name:'Old connector', is_revoked:true, revoked_at:date, created_at:date }],
    apiKey:'generated-test-value' }));
  await screen.findByText('Connector');
  click(title(/Copy Prefix/));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('demo');
  click(button('Revoke Key'));
  await sent('enterprise/api-keys/key1/revoke');
  click(screen.getAllByTitle(/Delete Key/).at(-1));
  await sent('enterprise/api-keys/key2',null,'DELETE');
  click(button(/Node.js/));
  click(title('Copy Code'));
  click(button('Generate New Key'));
  click(button(/Live Production/));
  click(button(/Sandbox Test/));
  input(/ERP Backend/, 'New key');
  click(screen.getAllByRole('checkbox')[0]);
  fireEvent.submit(screen.getByPlaceholderText(/ERP Backend/).form);
  await sent('enterprise/api-keys', { name:'New key', environment:'sandbox' });
  expect(await screen.findByText('generated-test-value')).toBeVisible();
});
it('searches, promotes, removes and adds a corporate address', async () => {
  const { sent } = open('address_book', () => ({ addresses:[address] }));
  await screen.findByText('Depot manager');
  input(/Filter by name/,'Depot');
  await sent(/addresses\?search=Depot/);
  click(title(/Set as Primary/));
  await sent('enterprise/addresses/addr1/default');
  click(await screen.findByTitle('Remove Address'));
  await sent('enterprise/addresses/addr1', null, 'DELETE');
  click(button(/Add Recipient/));
  input(/Kano Central/, 'Branch');
  input(/234 800/, user.phone);
  input(/operations@facility/, user.email);
  input(/Opposite Central/,'Library');
  input(/Plot 45/,hub.address);
  fireEvent.submit(screen.getByPlaceholderText(/Kano Central/).form);
  await sent('enterprise/addresses', { contactName:'Branch' });
});
it('saves company details and manages staff seats', async () => {
  const { sent } = open('settings', () => ({ account:{}, settings:{ company_name:'Test Group', staff_seats:seats },
    warehouses:[address], staff_seats:seats }));
  change(await screen.findByDisplayValue('Test Group'), 'Logistics');
  click(screen.getAllByText('Save Profile Changes')[0]);
  await sent('enterprise/settings', { company_name:'Logistics' });
  click(await screen.findByTitle('Revoke Seat'));
  await sent('enterprise/settings/staff/user-1', null,'DELETE');
  click(button('Invite Operator'));
  input(/Chinedu/,user.name);
  input(/c.okafor/,user.email);
  input(/Logistics Supervisor/,'Manager');
  click(button('Assign Staff Seat'));
  await sent('enterprise/settings/staff', { name:user.name, email:user.email, role:'Manager' });
});
it.each([true,false])('renders the verified=%s address response', async verified => {
  const { sent } = open('kyc_verify', () => ({ verified, citizenName:user.name, relocationStatus:'RELOCATED', isGroundTruthVerified:verified }));
  input(/Johnson/,user.name);
  input(/FC-01/,user.postcode);
  input(/234906/,user.phone);
  click(button('Verify'));
  await sent('enterprise/verify-address', { name:user.name, phone:user.phone, postcode:user.postcode });
  expect(await screen.findByText(verified ? 'Address Verified' : 'Unverified Address')).toBeVisible();
});
