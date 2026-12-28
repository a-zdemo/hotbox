const { test, assert, fixture, id, postcode, user, randomUUID } = require('../support/api');

// Missing references must be distinguished from storage failures. Each scenario
// receives an authenticated actor and an empty domain query result.
const missing = {
  customer: [
    ['customer/profile'], ['customer/digital-box'], ['customer/test-reroute-alert', {}],
    ['PUT customer/notification-preferences', {}], ['customer/request-otp', { type: 'email' }],
    ['PUT customer/claims/:id', {}], ['customer/claims/:id/cancel', {}],
    ['customer/shipments/:id/cancel', {}], ['customer/shipments/:id/return', {}],
    ['PUT notifications/:id/read', {}], ['shipments/track/unknown'],
    ['shipments/:id/resend-pickup-otp', {}], ['shipments/:id/reroute', { newPostcode: postcode }],
    ['verification/certificate/unknown'], ['hubs/:id']
  ],
  hub_owner: [
    ['PATCH hubs/mine', { capacity: 5 }], ['PATCH hub-applications/:id', { businessName: 'New', postcode }],
    ['hub-applications/:id/submit', {}]
  ],
  compliance_officer: [
    ['hub-applications/:id'], ['hub-applications/:id/schedule-inspection', { scheduledAt: '2030-06-01' }],
    ['hub-applications/:id/record-inspection', { result: 'ELIGIBLE' }],
    ['hub-applications/:id/review', { decision: 'APPROVED' }],
    ['verification/field-report/:id', { notes: 'Inspection' }],
    ['verification/riders/:id/review', { action: 'approve' }]
  ],
  ops_admin: [
    ['operations/hubs/:id/details'], ['operations/hubs/:id/toggle-intake', {}],
    ['operations/hubs/:id/toggle-status', { action: 'suspend' }], ['operations/exceptions/:id/details'],
    ['operations/exceptions/:id/resolve', { action: 'SETTLE' }],
    ['operations/exceptions/reassign-courier', { shipmentId: id, newRiderId: id }],
    ['operations/riders/:id/toggle-status', { action: 'suspend' }],
    ['operations/riders/:id/toggle-status', { action: 'reinstate' }],
    ['operations/riders/:id/assign-shipment', { shipmentId: id }],
    ['PUT operations/settings', { setting_key: 'missing', setting_value: {}, reason: 'Staff review' }],
    ['PATCH operations/users/:id/status', { status: 'active' }],
    ['operations/users/:id/password', { password: randomUUID() }], ['operations/users/:id/onboarding-email', {}],
    ['shipments/:id/resend-otp', {}], ['shipments/:id/flag-exception', {}],
    ['shipments/:id/reassign-bay', { bayCode: 'A' }], ['riders/me'], ['riders/verification'],
    ['riders/jobs/:id/arrived', {}], ['riders/jobs/:id/resend-pickup-otp', {}]
  ],
  enterprise_shipper: [
    ['enterprise/manifests/:id/export'], ['enterprise/api-keys', { name: 'Test' }],
    ['enterprise/api-keys/:id/revoke', {}], ['DELETE enterprise/api-keys/:id'],
    ['DELETE enterprise/addresses/:id'], ['PUT enterprise/addresses/:id/default', {}],
    ['enterprise/invoices/:id'], ['enterprise/invoices/:id/export'], ['enterprise/invoices/:id/pay', {}],
    ['PUT enterprise/settings', {}], ['enterprise/settings/staff', { ...user, role: 'staff' }],
    ['DELETE enterprise/settings/staff/:id'], ['enterprise/webhooks', { targetUrl: 'https://test.invalid' }],
    ['PUT enterprise/webhooks/:id/toggle', {}], ['DELETE enterprise/webhooks/:id'],
    ['enterprise/webhooks/:id/test', {}]
  ]
};
for (const [role, cases] of Object.entries(missing)) {
  for (const [path, body] of cases) {
    test(role + ' gets a missing-resource response for ' + path + (body?.action || ''), async t => {
      const { api, find } = fixture(t, role);
      await api(path.replace(':id', id), body, 404);
      assert.equal(find(/^COMMIT/), undefined);
    });
  }
}
const unavailable = {
  customer: ['auth/me', 'customer/profile', 'customer/digital-box', 'customer/legacy-box-request',
    'verification/certificate/sample', 'postcodes', 'postcodes/search/autocomplete?q=central', 'hubs/' + id,
    'hubs/nearby', 'customer/shipments', 'customer/claims', 'customer/tickets',
    'customer/addresses', 'customer/saved-hubs', 'wallets/me', 'payments/receipts', 'notifications',
    'shipments/my-shipments', 'shipments/track/unknown', 'hubs', 'hubs/mine', 'custody/timeline/' + id],
  ops_admin: ['operations/hubs/' + id + '/details', 'operations/postcode-adoption',
    'operations/postcode-occupants?postcode=' + postcode, 'operations/postcodes/' + postcode + '/catchment',
    'operations/exceptions/' + id + '/details', 'riders/me', 'riders/me/jobs', 'riders/radar/jobs',
    'riders/verification', 'hub-applications/' + id, 'operations/hubs', 'operations/riders', 'operations/users', 'operations/postcodes/directory',
    'operations/stats', 'operations/active-shipments', 'operations/audit/logs', 'operations/reports/analytics',
    'operations/exceptions', 'operations/settings', 'hub-applications'],
  compliance_officer: ['verification/queue', 'verification/stats', 'verification/field-queue', 'verification/rider-applications'],
  enterprise_shipper: ['enterprise/billing/summary', 'enterprise/invoices/' + id, 'enterprise/invoices/' + id + '/export',
    'enterprise/manifests/' + id + '/export', 'enterprise/webhooks/logs', 'enterprise/claims/' + id, 'enterprise/account', 'enterprise/claims', 'enterprise/claims/summary',
    'enterprise/claims/eligible-shipments', 'enterprise/shipments', 'enterprise/manifests',
    'enterprise/addresses', 'enterprise/settings', 'enterprise/invoices', 'enterprise/webhooks']
};
for (const [role, paths] of Object.entries(unavailable)) {
  test(role + ' reads report a public error and unique reference during a database outage', async t => {
    const { api } = fixture(t, role, () => { throw Error('internal test detail'); });
    const seen = new Set();
    for (const path of paths) {
      const result = await api(path, null, 500);
      assert.equal(result.code, 'SERVICE_ERROR', path);
      assert.doesNotMatch(JSON.stringify(result), /internal test detail/);
      assert.ok(result.requestId);
      seen.add(result.requestId);
    }
    assert.equal(seen.size, paths.length);
  });
}
test('invalid field coordinates and times never reach storage', async t => {
  const { api, calls } = fixture(t, 'nipost_verifier');
  for (const invalid of [{ lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { accuracyM: -1 },
    { capturedAt: 'invalid' }, { photoUrl: 'a'.repeat(501) }, { notes: 'a'.repeat(2001) },
    { inspectionReference: 'a'.repeat(81) }, { notes: '' }]) {
    await api('verification/field-report/' + id, { notes: 'Visit', ...invalid }, 400);
  }
  assert.equal(calls.length, 0);
});
test('invalid rider inputs cannot modify the record', async t => {
  const { api, calls } = fixture(t, 'rider');
  const valid = { phone: user.phone, nin: '0'.repeat(11), driversLicenseNo: 'TEST', postcode, vehicleType: 'van' };
  for (const changes of [{ nin: '123' }, { driversLicenseNo: '' }, { driversLicenseNo: 'x'.repeat(80) },
    { vehicleType: 'invalid' }, { plateNumber: 'x'.repeat(80) }, { postcode: '' }, { postcode: 'x'.repeat(80) },
    { operationalPostcodes: Array(150).fill(postcode) }]) {
    await api('PATCH riders/profile', { ...valid, ...changes }, 400);
  }
  assert.equal(calls.length, 0);
});

// Simulate a storage outage at the first domain query. Keep the real route
// middleware and error formatter in place. A failed write must never commit.
const writes = {
  customer: [
    ['auth/login', { identifier: user.email, password: randomUUID() }],
    ['auth/forgot-password', { email: user.email }],
    ['auth/reset-password', { token: randomUUID(), password: randomUUID() }],
    ['PUT customer/notification-preferences'], ['customer/test-reroute-alert'],
    ['customer/link-legacy-box', { legacyBoxNumber: '123', registeredPhone: user.phone }],
    ['customer/legacy-box-request/withdraw', { requestId: id }],
    ['customer/request-otp'], ['customer/verify-contact', { otp: '000000' }],
    ['customer/reset-verification'], ['customer/digital-box/cancel'],
    ['customer/addresses', { postcode, streetAddress: 'Street', areaNeighbourhood: 'City', state: 'FCT', lat: 9 }],
    ['DELETE customer/addresses/:id'], ['customer/saved-hubs/:id'],
    ['customer/claims', { shipmentId: id, description: 'Lost parcel' }],
    ['PUT customer/claims/:id'], ['customer/claims/:id/cancel'],
    ['customer/tickets', { subject: 'Follow up', message: 'Tracking' }],
    ['customer/shipments/:id/cancel'], ['customer/shipments/:id/return'],
    ['shipments/:id/reroute', { newPostcode: postcode }], ['shipments/:id/resend-pickup-otp'],
    ['PUT notifications/:id/read'], ['PUT notifications/mark-all-read'],
    ['verification/submit', { entityType: 'user', entityId: id, track: 'TRACK_A_ADDRESS', documentType: 'PROOF_OF_ADDRESS' }]
  ],
  hub_owner: [
    ['hub-applications', { businessName: 'Store', postcode }], ['PATCH hub-applications/:id'],
    ['hub-applications/:id/submit'], ['PATCH hubs/mine', { capacity: 10 }]
  ],
  compliance_officer: [
    ['hub-applications/:id/schedule-inspection', { scheduledAt: '2030-01-10' }],
    ['hub-applications/:id/record-inspection', { result: 'NOT_ELIGIBLE' }],
    ['hub-applications/:id/review', { decision: 'REJECTED', note: 'Review' }],
    ['verification/seed'], ['verification/field-report/:id', { notes: 'Inspection' }],
    ['verification/review/:id', { status: 'REJECTED', rejectionReason: 'Incomplete' }],
    ['verification/riders/:id/review', { action: 'reject', reason: 'Incomplete' }]
  ],
  ops_admin: [
    ['operations/hubs/seed-ndaps'], ['operations/hubs/:id/toggle-intake'], ['operations/hubs/:id/toggle-status'],
    ['operations/postcodes/register', { postcode, state: 'FCT', lga: 'Abuja' }],
    ['operations/exceptions/seed'], ['operations/exceptions/:id/resolve', { action: 'APPROVE' }],
    ['operations/exceptions/reassign-courier', { shipmentId: id, newRiderId: id }],
    ['operations/exceptions/authorize-return', { shipmentId: id }],
    ['operations/riders/:id/assign-shipment', { shipmentId: id }],
    ['operations/riders/:id/toggle-status', { action: 'suspend' }],
    ['PATCH operations/users/:id/status', { status: 'active' }],
    ['operations/users/:id/password', { password: randomUUID() }], ['operations/users/:id/onboarding-email'],
    ['PUT operations/settings', { setting_key: 'fees', setting_value: {}, reason: 'review' }],
    ['shipments/:id/resend-otp'], ['shipments/:id/reassign-bay'], ['shipments/:id/flag-exception'],
    ['riders/jobs/:id/accept'], ['riders/jobs/:id/arrived'], ['riders/jobs/:id/resend-pickup-otp']
  ],
  enterprise_shipper: [
    ['enterprise/api-keys'], ['enterprise/api-keys/:id/revoke'], ['DELETE enterprise/api-keys/:id'],
    ['enterprise/invoices/:id/pay'], ['enterprise/claims', {
      shipmentId: id, claimType: 'LOST_PARCEL', description: 'Lost parcel', claimAmountNgn: 50
    }],
    ['enterprise/addresses', { contactName: user.name, contactPhone: user.phone, postcode, streetAddress: 'Test' }],
    ['DELETE enterprise/addresses/:id'], ['PUT enterprise/addresses/:id/default'],
    ['PUT enterprise/settings'], ['enterprise/settings/staff', { ...user, role: 'staff' }],
    ['DELETE enterprise/settings/staff/:id'], ['enterprise/verify-address', { phone: user.phone }],
    ['enterprise/shipments/bulk'], ['enterprise/webhooks', { targetUrl: 'https://example.invalid' }],
    ['PUT enterprise/webhooks/:id/toggle'], ['DELETE enterprise/webhooks/:id'], ['enterprise/webhooks/:id/test']
  ]
};
for (const [role, cases] of Object.entries(writes)) {
  for (const [path, body = {}] of cases) {
    test(role + ' gets a safe write error on ' + path, async t => {
      const { api, find } = fixture(t, role, sql => {
        if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return [];
        throw Error('unavailable fixture');
      });
      const data = await api(path.replace(':id', id), path.startsWith('DELETE ') ? undefined : body, 500);
      assert.equal(data.code, 'SERVICE_ERROR');
      assert.doesNotMatch(data.error, /unavailable fixture/);
      assert.equal(find(/^COMMIT/), undefined);
    });
  }
}
