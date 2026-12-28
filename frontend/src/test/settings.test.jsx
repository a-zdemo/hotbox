import { render, screen } from '@testing-library/react';
import { it, expect } from 'vitest';
import { mockApi, button, click, title, change, input, date } from './fixtures';
import SettingsManagement from '../components/SettingsManagement';

const tabs = [
  ['Delivery Rates','pricing_matrix', ['base_small_ngn','base_medium_ngn','base_large_ngn','multipliers.HUB_TO_HUB',
    'multipliers.DOOR_TO_HUB','multipliers.HUB_TO_DOOR','multipliers.DOOR_TO_DOOR','extra_kg_rate_ngn','insurance_rate_pct']],
  ['Partner Payouts','partner_commissions',['hub_intake_fee_ngn','hub_release_fee_ngn','hub_storage_share_pct',
    'courier_pickup_ngn','courier_delivery_ngn','platform_commission_pct']],
  ['Hub Storage & Fees','hub_storage_policy',['free_storage_days','daily_overdue_fee_ngn','max_storage_days_before_rts','reminder_window_hours']],
  ['Delivery Targets & Rules','sla_benchmarks',['collection_otp_validity_hours','courier_pickup_sla_mins','stalled_shipment_alert_hours']],
  ['Digital Box Fees','digital_box_fees',['annual_subscription_fee_ngn','doorway_inspection_fee_ngn','poa_revalidation_fee_ngn',
    'poa_revalidation_months','grace_period_days','free_trial_days']],
  ['Legacy Link Fees','legacy_box_link_fees',['nipost_verification_fee_ngn','hotbox_platform_fee_ngn']],
  ['Rider Registration','rider_registration_fees',['registration_fee_ngn']]
];
function openSettings() {
  const settings = Object.fromEntries(tabs.map(([description,key]) => [key,{ description, value:{} }]));
  settings.pricing_matrix.value = { rate_version:'current-rates', multipliers:{} };
  settings.nipost_registry = { description:'NIPOST', value:{ enabled:false, match_policy:'name_or_phone' } };
  const api = mockApi(() => ({ settings, audit_history:[{ id:'event', correlation_id:'tx-1', created_at:date,
    details:{ reason:'Change approved', setting_key:'pricing_matrix' } }] }));
  render(<SettingsManagement />);
  return api;
}
for (const [label,key,fields] of tabs) {
  it('saves only the selected settings with an audit reason for ' + label, async () => {
    const { requests, sent } = openSettings();
    await screen.findByDisplayValue('current-rates');
    click(button(label));
    const controls = screen.getAllByRole('spinbutton');
    expect(controls).toHaveLength(fields.length);
    controls.forEach((node,i) => change(node,String(i+2)));
    if (key === 'hub_storage_policy') click(screen.getByRole('checkbox'));
    if (key === 'pricing_matrix') change(screen.getByDisplayValue('current-rates'),'revised');
    click(button('Save Now'));
    expect(requests.some(r => r.method === 'PUT')).toBe(false);
    input(/Updated fuel rate/, 'Approved revision');
    click(button(/Authorize & Save/));
    await sent('operations/settings',{ setting_key:key, reason:'Approved revision' },'PUT');
    const { setting_value } = requests.find(r => r.method === 'PUT').body;
    fields.forEach((field,i) => expect(setting_value).toHaveProperty(field,i+2));
    if (key === 'pricing_matrix') expect(setting_value.rate_version).toBe('revised');
    await screen.findByText(/Settings updated successfully/);
  });
}
it('reverts uncommitted registry settings and inspects the audit history', async () => {
  const { requests } = openSettings();
  await screen.findByDisplayValue('current-rates');
  click(button('NIPOST Registry'));
  click(screen.getByRole('switch'));
  change(screen.getByRole('combobox'),'name_only');
  click(screen.getAllByRole('button',{ name:'Revert' })[0]);
  expect(screen.getByRole('switch')).toHaveAttribute('aria-checked','false');
  expect(screen.getByRole('combobox')).toHaveValue('name_or_phone');
  click(button(/Audit History/));
  expect(screen.getByText(/Change approved/)).toBeVisible();
  click(title(/correlation ID/i));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('tx-1');
  expect(requests.every(r => r.method === 'GET')).toBe(true);
});
