const { randomUUID } = require('node:crypto');
const testPassword = () => 'Aa1!' + randomUUID();
const testLocalPhone = '080' + '0'.repeat(8);
const testPhone = '+234' + testLocalPhone.slice(1);
const recipientPhone = testPhone.slice(0, -1) + '1';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  validate, registerSchema, loginSchema, forgotPasswordSchema, resetPasswordSchema,
  bookingSchema, custodyTransferSchema
} = require('../../src/middleware/validate');
const { SELF_SIGNUP_ROLES, STAFF_ROLES } = require('../../src/config/roles');

const validRegistration = {
  name: 'Test Customer',
  phone: testPhone,
  email: 'customer@example.invalid',
  password: testPassword()
};

test('registerSchema defaults the role to customer', () => {
  const parsed = registerSchema.parse(validRegistration);
  assert.equal(parsed.role, 'customer');
});

test('registerSchema rejects an unknown role', () => {
  assert.throws(() => registerSchema.parse({ ...validRegistration, role: 'wizard' }));
});

test('registerSchema rejects privileged roles on the self-service path', () => {
  for (const role of STAFF_ROLES) {
    assert.throws(
      () => registerSchema.parse({ ...validRegistration, role }),
      `${role} must never be self-assignable`
    );
  }
});

test('registerSchema only exposes the four public account types', () => {
  for (const role of SELF_SIGNUP_ROLES) {
    const payload = { ...validRegistration, role };
    if (role === 'rider') {
      payload.nin = '0'.repeat(11);
      payload.driversLicenseNo = 'TST' + '0'.repeat(9);
      payload.postcode = 'FC-01-A03-FK-01';
    }
    const parsed = registerSchema.parse(payload);
    assert.equal(parsed.role, role);
  }
});

test('registerSchema accepts rider identity fields and bounds their length', () => {
  const parsed = registerSchema.parse({
    ...validRegistration,
    role: 'rider',
    nin: '0'.repeat(11),
    driversLicenseNo: 'TST' + '0'.repeat(9),
    postcode: 'FC-01-A03-FK-01'
  });
  assert.equal(parsed.nin, '0'.repeat(11));
  assert.equal(parsed.driversLicenseNo, 'TST' + '0'.repeat(9));
  assert.equal(parsed.postcode, 'FC-01-A03-FK-01');

  assert.throws(() => registerSchema.parse({ ...validRegistration, role: 'rider', nin: '1'.repeat(21) }));
  assert.throws(() => registerSchema.parse({ ...validRegistration, role: 'rider', driversLicenseNo: 'L'.repeat(51) }));
});

test('registerSchema makes NIN, driver licence and postcode compulsory for riders', () => {
  const rider = {
    ...validRegistration,
    role: 'rider',
    nin: '0'.repeat(11),
    driversLicenseNo: 'TST' + '0'.repeat(9),
    postcode: 'FC-01-A03-FK-01'
  };

  assert.throws(() => registerSchema.parse({ ...rider, nin: undefined }));
  assert.throws(() => registerSchema.parse({ ...rider, nin: '12345' }));
  assert.throws(() => registerSchema.parse({ ...rider, driversLicenseNo: undefined }));
  assert.throws(() => registerSchema.parse({ ...rider, postcode: undefined }));
  assert.throws(() => registerSchema.parse({ ...rider, postcode: '   ' }));

  // The same fields stay optional for every other self-service account type.
  assert.ok(registerSchema.parse({ ...validRegistration, role: 'customer' }));
});

test('registerSchema requires a verified contact channel and a strong password', () => {
  assert.throws(() => registerSchema.parse({ ...validRegistration, email: undefined }));
  assert.throws(() => registerSchema.parse({ ...validRegistration, email: 'not-an-email' }));
  assert.throws(() => registerSchema.parse({ ...validRegistration, password: undefined }));
  assert.throws(() => registerSchema.parse({ ...validRegistration, password: 'x' }));
});

test('loginSchema requires both an identifier and a password', () => {
  const parsed = loginSchema.parse({ identifier: 'customer@example.invalid', password: testPassword() });
  assert.equal(parsed.identifier, 'customer@example.invalid');
  assert.throws(() => loginSchema.parse({ identifier: 'customer@example.invalid' }));
  assert.throws(() => loginSchema.parse({ password: testPassword() }));
});

test('password recovery schemas validate their inputs', () => {
  assert.throws(() => forgotPasswordSchema.parse({ email: 'nope' }));
  assert.ok(forgotPasswordSchema.parse({ email: 'customer@example.invalid' }));
  assert.throws(() => resetPasswordSchema.parse({ token: 'short', password: testPassword() }));
  assert.ok(resetPasswordSchema.parse({ token: 'a'.repeat(32), password: testPassword() }));
});

test('bookingSchema applies service defaults', () => {
  const parsed = bookingSchema.parse({
    senderPhone: testPhone,
    senderPostcode: 'FC-01-A03-FK-01',
    senderAddressText: 'Plot 10',
    recipientName: 'Test Recipient',
    recipientPhone,
    recipientPostcode: 'FC-01-A03-FK-01',
    recipientAddressText: 'Jabi Lake Mall'
  });
  assert.equal(parsed.serviceType, 'DOOR_TO_HUB');
  assert.equal(parsed.size, 'medium');
  assert.equal(parsed.quantity, 1);
  assert.equal(parsed.weightKg, 1.0);
});

test('bookingSchema accepts a quantity within the parcel ceiling', () => {
  const parsed = bookingSchema.parse({
    senderPhone: testPhone,
    senderPostcode: 'FC-01-A03-FK-01',
    senderAddressText: 'Plot 10',
    recipientName: 'Test Recipient',
    recipientPhone,
    recipientPostcode: 'FC-01-A03-FK-01',
    recipientAddressText: 'Jabi Lake Mall',
    quantity: 12
  });
  assert.equal(parsed.quantity, 12);
});

test('bookingSchema rejects a quantity above the parcel ceiling', () => {
  assert.throws(() => bookingSchema.parse({
    senderPhone: testPhone,
    senderPostcode: 'FC-01-A03-FK-01',
    senderAddressText: 'Plot 10',
    recipientName: 'Test Recipient',
    recipientPhone,
    recipientPostcode: 'FC-01-A03-FK-01',
    recipientAddressText: 'Jabi Lake Mall',
    quantity: 51
  }));
});

test('custodyTransferSchema defaults the verification method to OTP', () => {
  const parsed = custodyTransferSchema.parse({
    shipmentId: 'ship-1',
    handoverType: 'SENDER_TO_RIDER',
    verificationToken: '1234'
  });
  assert.equal(parsed.verificationMethod, 'OTP');
});

test('validate middleware responds 400 with field details on invalid input', () => {
  const req = { body: { name: 'X', phone: '123' } };
  const res = {
    statusCode: null,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
  let nextCalled = false;

  validate(registerSchema)(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 400);
  assert.ok(Array.isArray(res.payload.details));
});

test('validate middleware calls next and attaches the parsed body on valid input', () => {
  const req = { body: validRegistration };
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
  let nextCalled = false;

  validate(registerSchema)(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
  assert.equal(req.validatedBody.role, 'customer');
});
