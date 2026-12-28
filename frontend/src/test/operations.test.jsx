import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, title, input, select, date, shipment, hub, user, failure } from './fixtures';
import AuditLogManagement from '../components/AuditLogManagement';
import ExceptionManagement from '../components/ExceptionManagement';
import HubManagement from '../components/HubManagement';
import PostcodeManagement from '../components/PostcodeManagement';

const transfer = { id:'tx1', created_at:date, shipment_id:shipment.id, shipment_status:shipment.status,
  tracking_code:shipment.tracking_code, previous_holder_type:'RIDER', new_holder_type:'HUB', previous_holder_name:'Courier',
  new_holder_name:hub.name, verification_method:'OTP', actor_name:user.name, actor_role:'rider',
  handover_type:'RIDER_TO_HUB', notes:'Arrived intact', verification_token:'fixture' };
const log = { id:'log1', created_at:date, actor_name:user.name, actor_email:user.email, action:'FLAG_EXCEPTION',
  entity_type:'shipment', entity_tracking_code:shipment.tracking_code, entity_id:shipment.id, details:{ reason:'Broken seal' }, correlation_id:'corr-a' };
it('searches both audit streams and opens a custody certificate linked to the shipment', async () => {
  mockApi(() => ({ custody_transfers:[transfer], audit_logs:[log], summary:{ chain_integrity_pct:100 } }));
  const open = vi.fn();
  render(<AuditLogManagement onSelectShipment={open} />);
  await screen.findByText('HB-9001');
  input(/Search by tracking ID/, 'missing');
  expect(screen.queryByText('HB-9001')).toBeNull();
  input(/Search by tracking ID/, 'intact');
  click(button('Export Custody'));
  click(button('Inspect'));
  click(button(/Open Shipment Dossier/));
  expect(open).toHaveBeenCalledWith('HB-9001');
  click(button(/Administrative Security Trail/));
  input(/Search staff/, 'seal');
  click(button('Export Admin'));
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(2);
  click(title(/correlation ID/i));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('corr-a');
  click(button('Inspect'));
  click(button(/Close Certificate/));
  input(/Search staff/, 'missing');
  expect(screen.queryByRole('button', { name:'Inspect' })).toBeNull();
});

const hubs = ['accredited','pending','suspended'].map((status,i) => ({
  ...hub, status, id:'h'+i, business_name:'Depot '+i, address_text:hub.address, owner_name:user.name, cac_number:'REG1',
  lga:'AMAC', capacity:100, utilization_pct:[91,70,10][i], is_accepting_parcels:!i, current_load:10, total_bays:12,
  security_features:['cctv','fire_extinguisher','locked_storage','biometric_access','alarm'], distance_km:2, rating:4
}));
it('inspects occupied and free bays and changes hub status and intake', async () => {
  const { sent } = mockApi(() => ({ hubs, states:['FCT'], counts:{ total:3 }, message:'Updated',
    bays:[{ id:'b1', bay_code:'Bay-1', is_occupied:true, tracking_code:shipment.tracking_code }, { id:'b2', bay_code:'Bay-2' }] }));
  render(<HubManagement onSelectShipment={vi.fn()} />);
  await screen.findByText('Depot 0');
  click(button('Export Hubs'));
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  click(title('Inspect Hub & Bays'));
  await screen.findByText('Bay-2');
  click(button(/Pause Parcel Intake/));
  await sent('operations/hubs/h0/toggle-intake');
  click(await screen.findByText(/Suspend Hub Accreditation/));
  await sent('operations/hubs/h0/toggle-status', { status:'suspended' });
  click(await screen.findByText(/Close Inspector/));
  input(/Search by Hub Name/, 'Depot');
  select(0,'FCT');
  await sent(/operations\/hubs\?.*search=Depot/);
  click(button(/Reset Filters/));
  expect(screen.getByPlaceholderText(/Search by Hub Name/)).toHaveValue('');
});

const relief = { ...user, name:'Relief courier', vehicle_type:'van', plate_number:'AB-123', rating:4 };
it('looks up serviced and unknown postcodes and inspects catchment assignments', async () => {
  const postcodes = ['ACTIVE_SERVICED','HUB_CATCHMENT','EXPANSION_ZONE'].map((service_status,i) => ({
    service_status, postcode:'90000'+i, canonical_postcode:'90000'+i, state:'FCT', neighbourhood:'District '+i,
    legacy_code:'90000'+i, hub_count:1, rider_count:1, hubs, tier:'SAME_DAY_COMMUNITY' }));
  const { sent } = mockApi(path => path.includes('999999') ? failure('Unknown code',404) :
    { postcodes, states:['FCT'], postcode:user.postcode, segments:{ state:'FC', lga:'01', district:'A03', area:'FK', unit:'01' },
      nearby_hubs:hubs, assigned_riders:[relief] });
  render(<PostcodeManagement />);
  await screen.findAllByTitle(/View Delivery Coverage/);
  click(button(/Export CSV/));
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  click(title(/View Delivery Coverage/));
  expect(await screen.findByText('Relief courier')).toBeVisible();
  click(button(/Close Details/));
  input(/Enter address code/,'999999');
  click(button(/Validate Postcode/));
  await screen.findByText(/Unknown code/);
  input(/Enter address code/,'900001');
  fireEvent.keyDown(screen.getByPlaceholderText(/Enter address code/), { key:'Enter' });
  await sent(/900001\/catchment/);
  input(/Search by zone/, 'district');
  await sent(/directory\?search=district/);
});

const incidents = ['DAMAGE_CLAIM','STALLED_IN_TRANSIT','OVERDUE_HOLDING'].map((incident_type,i) => ({
  id:'incident'+i, incident_type, type:i ? 'SHIPMENT' : 'CLAIM', shipment_id:shipment.id, tracking_code:'INC-'+i,
  customer_name:user.name, customer_phone:user.phone, recipient_name:shipment.recipient_name, current_custodian:'Hub',
  description:'Parcel held', amount_ngn:4500, status:'OPEN', service_type:'DOOR_TO_HUB', route:'Central', severity:['CRITICAL','HIGH','MEDIUM'][i],
  evidence_urls:['https://example.invalid/parcel'] }));
it.each([0,1,2])('submits the correct disposition for incident %i', async index => {
  const { sent } = mockApi(() => ({ exceptions:incidents, available_riders:[relief], timeline:[transfer],
    success:true, message:'Case resolved' }));
  render(<ExceptionManagement onSelectShipment={vi.fn()} />);
  await screen.findAllByText('View Details');
  click(button(/Export CSV/));
  click((await screen.findAllByText('View Details'))[index]);
  await screen.findByText(/Arrived intact/);
  if (index === 0) {
    click(button(/Reject Claim/));
    click(button(/Approve Full Claim/));
    click(button(/Settle & Compensate/));
    input(/45000/, '1500');
    input(/Detail reasoning/, 'Item assessed');
    click(button(/Commit .* Disposition/));
    await sent('operations/exceptions/incident0/resolve', { action:'SETTLE', resolutionAmountNgn:1500, resolutionNotes:'Item assessed' });
  } else if (index === 1) {
    click(button(/Reassign Courier/));
    input(/Courier vehicle/, 'Broken van');
    click(button(/Commit Courier Reassignment/));
    await sent('operations/exceptions/reassign-courier', { reason:'Broken van', shipmentId:shipment.id, newRiderId:user.id });
  } else {
    click(button(/Authorize RTS/));
    input(/Detail customer/,'Refused');
    click(button(/Authorize Return to Sender/));
    await sent('operations/exceptions/authorize-return',{ reason:'Refused', shipmentId:shipment.id });
  }
  expect(await screen.findByText('Case resolved')).toBeVisible();
});
