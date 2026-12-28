import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, title, change, input, select, date, shipment, hub, user, failure } from './fixtures';
import HubStationConsole from '../components/HubStationConsole';
import HubApplicationsPanel from '../components/operations/HubApplicationsPanel';
import LegacyLinkRemittance from '../components/operations/LegacyLinkRemittance';

const station = { hub:{ ...hub, business_name:hub.name, capacity:12, current_load:1, owner_name:'Test owner', address_text:hub.address },
  stats:{ inbound_today:5, collected_total:20, open_bays:11 }, staff:[{ ...user, is_active:true }],
  bays:[{ ...shipment, bay_code:'S1', size_tier:'Small', is_occupied:true, received_at_hub_at:date },
    { bay_code:'L1', size_tier:'Large', is_occupied:false }] };
it('navigates intake and collection and filters occupied storage by tier', async () => {
  mockApi(() => station);
  const navigate = vi.fn();
  const view = activeNav => <HubStationConsole activeNav={activeNav} setActiveNav={navigate} hubs={[hub]} showToast={vi.fn()} />;
  const { rerender } = render(view('hub_overview'));
  click(await screen.findByText(/Open Intake Scanner/));
  click(button(/Verify Collection Code/));
  expect(navigate.mock.calls).toEqual([['parcel_intake'],['collection']]);
  rerender(view('storage_bays'));
  expect(title(/S1 \(Small\)/)).toBeVisible();
  click(button('Large'));
  expect(screen.queryByTitle(/S1 \(Small\)/)).toBeNull();
  expect(title(/L1 \(Large\)/)).toBeVisible();
  rerender(view('overdue'));
  expect(screen.getByText(shipment.tracking_code)).toBeVisible();
  rerender(view('earnings'));
  expect(screen.getAllByText(/Earnings|Payout/i).length).toBeGreaterThan(0);
});
it.each([true,false])('validates capacity before sending changes (success %s)', async ok => {
  const { sent } = mockApi((path,body) => body && !ok ? failure('Below current load') : station);
  render(<HubStationConsole activeNav="hub_profile" setActiveNav={vi.fn()} showToast={vi.fn()} />);
  const capacity = await screen.findByDisplayValue('12');
  change(capacity,'0');
  fireEvent.submit(capacity.form);
  await screen.findByText(/Enter a valid capacity/);
  change(capacity,'24');
  click(button('Update'));
  await sent('hubs/mine',{ capacity:24 },'PATCH');
  expect(await screen.findByText(ok ? 'Capacity updated.' : 'Below current load')).toBeVisible();
});
const application = { id:'app1', applicant:user, reference:'ACC-1', businessName:hub.name, submittedAt:date, postcode:hub.postcode,
  status:'INSPECTION_SCHEDULED', formData:{ addressText:hub.address, state:'FCT', capacity:100, operatingDays:['Monday','Friday'] } };
it.each(['schedule','record','review'])('validates the accreditation workflow at %s', async action => {
  const { sent } = mockApi(() => ({ applications:[application], application, hub, users:[{...user,role:'compliance_officer'}],
    inspections:[{ id:'ins1', scheduled_at:date, inspector_name:user.name, lat:9, lng:7, findings:'Site visited' }] }));
  const { container } = render(<HubApplicationsPanel />);
  click(await screen.findByText('Review'));
  await screen.findByText('Site visited');
  if (action === 'schedule') {
    const time = container.querySelector('input[type=datetime-local]');
    change(time,'2028-06-03T09:00');
    change(time.form.querySelector('select'),user.id);
    click(button(/Schedule inspection/));
    await sent('hub-applications/app1/schedule-inspection',{ scheduledAt:'2028-06-03T09:00', inspectorId:user.id });
  } else if (action === 'record') {
    const field = screen.getByPlaceholderText(/What the inspector/);
    change(field.form.querySelector('select'),'ELIGIBLE');
    change(field,'Passed all checks');
    const [lat,lng] = field.form.querySelectorAll('input[type=number]');
    change(lat,'9');
    change(lng,'7');
    click(button(/Record result/));
    await sent('hub-applications/app1/record-inspection',{ findings:'Passed all checks', result:'ELIGIBLE' });
  } else {
    const field = screen.getByPlaceholderText(/Reason for the decision/);
    change(field.form.querySelector('select'),'APPROVED');
    expect(button(/Submit decision/)).toBeDisabled();
    change(field.form.querySelector('select'),'ADDITIONAL_INFORMATION_REQUIRED');
    change(field,'Submit proof');
    click(button(/Submit decision/));
    await sent('hub-applications/app1/review',{ note:'Submit proof', decision:'ADDITIONAL_INFORMATION_REQUIRED' });
  }
});
it('exports approved fees and records a remittance for the selected period', async () => {
  const create = vi.fn(() => 'blob:test');
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = vi.fn(); });
  const period = { from:'2025-05-01',to:'2025-05-31' };
  const { sent } = mockApi(() => ({ message:'Recorded', summary:{ period, totalAmountNgn:200, nipostAmountNgn:150, hotboxAmountNgn:50, lineItemCount:1 },
    lineItems:[{ id:'l1', created_at:date, reference:'Payment-1', amount_ngn:200, transaction_type:'NIPOST_VERIFICATION_FEE', user_name:user.name }],
    remittances:[{ id:'rem1', fee_reference:'May fees', status:'RECORDED', period_start:period.from, period_end:period.to }] }));
  const { container } = render(<LegacyLinkRemittance />);
  await screen.findByText('Payment-1');
  const [from,to] = container.querySelectorAll('input[type=date]');
  change(from,period.from);
  change(to,period.to);
  click(button(/Export CSV/));
  await waitFor(() => expect(create).toHaveBeenCalled());
  click(button(/Record remittance/));
  input(/Remittance reference/,'Batch 1');
  input(/Notes/,'Reconciled');
  click(screen.getAllByRole('button',{ name:/Record remittance/ }).at(-1));
  await sent('operations/legacy-box-links/remittance',{ ...period, reference:'Batch 1',notes:'Reconciled' },'POST');
});
