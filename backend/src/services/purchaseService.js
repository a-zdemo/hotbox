const crypto = require('node:crypto');
const db = require('../config/db');
const { kobo } = require('../lib/money');
const { generateOtp } = require('../utils/otp');
const settingsService = require('./settingsService');
const digitalBoxService = require('./digitalBoxService');

class PurchaseError extends Error {
  constructor(status, details) {
    super(details.error);
    this.status = status;
    this.details = details;
  }
}

function generateTrackingCode(postcode) {
  const cleanPostcode = (postcode || '900001').replace(/[^A-Z0-9]/gi, '').slice(0, 6);
  const randomNum = Math.floor(1000 + Math.random() * 9000);
  return `HBX-${cleanPostcode}-${randomNum}`;
}
// Dispatch fee per parcel size. Shared by the booking endpoint and the quote
// endpoint so the wallet check before checkout never drifts from the charge.
const SIZE_PRICES_NGN = { small: 1200.00, medium: 1600.00, large: 2400.00 };

const PARCEL_QUANTITY_MIN = 1;
const PARCEL_QUANTITY_MAX = 50;

function clampQuantity(value) {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return PARCEL_QUANTITY_MIN;
  return Math.min(PARCEL_QUANTITY_MAX, Math.max(PARCEL_QUANTITY_MIN, parsed));
}

async function debit(client, user, amount, prefix, description, shipmentId = null) {
  const wallet = (await db.query('SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE', [user.id])).rows[0];
  const balance = kobo(wallet?.balance_ngn ?? 0);
  const price = kobo(amount);
  if (balance < price) {
    throw new PurchaseError(400, { error: 'Insufficient wallet balance.', reason: 'INSUFFICIENT_FUNDS',
      currentBalance: balance / 100, required: amount });
  }
  if (!price) return { reference: null, newBalance: balance / 100 };
  const newBalance = (balance - price) / 100;
  const reference = prefix + '-' + crypto.randomUUID();
  await client.query('UPDATE wallets SET balance_ngn = $1, ledger_balance_ngn = ledger_balance_ngn - $3, updated_at = NOW() WHERE id = $2',
    [newBalance, wallet.id, amount]);
  await client.query(
    `INSERT INTO transactions (wallet_id, transaction_type, amount_ngn, net_amount_ngn,
      balance_before_ngn, balance_after_ngn, reference, payment_gateway, gateway_reference,
      status, metadata, shipment_id)
      VALUES ($1, 'BOOKING_PAYMENT', $2, $2, $3, $4, $5, 'WALLET', $5, 'COMPLETED', $6, $7)`,
    [wallet.id, amount, balance / 100, newBalance, reference, JSON.stringify({ description }), shipmentId]);
  return { reference, newBalance };
}

async function booking(user, draft, client) {
  const {
    serviceType = 'DOOR_TO_HUB',
    senderName,
    senderPhone,
    senderPostcode,
    senderAddressText,
    recipientName,
    recipientPhone,
    recipientEmail,
    recipientPostcode,
    recipientAddressText,
    destinationHubId,
    size = 'medium',
    quantity = 1,
    weightKg = 1.0,
    packageDescription,
    declaredValueNgn = 0.00
  } = draft;
    const trackingCode = generateTrackingCode(destinationHubId ? recipientPostcode : senderPostcode);
    // The pickup OTP is deliberately not issued at booking. It is minted when
    // the assigned rider confirms arrival, so its 10-minute window covers the
    // actual handover instead of expiring while the rider travels.
    const deliveryOtp = generateOtp();
    const collectionQrToken = `QR-PASS-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;

    // Dispatch fee is charged per parcel: unit rate multiplied by quantity.
    const parcelQuantity = clampQuantity(quantity);
    const unitPriceNgn = SIZE_PRICES_NGN[size] || SIZE_PRICES_NGN.medium;
    const pricingTotal = unitPriceNgn * parcelQuantity;

    const result = await db.query(
      `INSERT INTO shipments (
         tracking_code, service_type, sender_id, sender_name, sender_phone,
         sender_postcode, sender_address_text, recipient_name, recipient_phone,
         recipient_email, recipient_postcode, recipient_address_text,
         destination_hub_id, size, quantity, weight_kg, package_description,
         declared_value_ngn, pickup_otp, pickup_otp_expires_at, delivery_otp, collection_qr_token,
         status, pricing_total_ngn, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, 'BOOKED', $23, NOW() + INTERVAL '3 days')
       RETURNING *`,
      [
        trackingCode,
        serviceType,
        user.id,
        senderName || user.name,
        senderPhone || user.phone,
        senderPostcode,
        senderAddressText || 'Sender Address',
        recipientName,
        recipientPhone,
        recipientEmail || null,
        recipientPostcode,
        recipientAddressText || 'Recipient Destination',
        destinationHubId || null,
        size,
        parcelQuantity,
        weightKg,
        packageDescription || 'Parcel',
        declaredValueNgn,
        null,
        null,
        deliveryOtp,
        collectionQrToken,
        pricingTotal
      ]
    );

    const newShipment = result.rows[0];
    const settled = await debit(client, user, pricingTotal, 'BOOKING', 'Shipment ' + trackingCode, newShipment.id);
    return { message: 'Shipment successfully booked.', shipment: newShipment, ...settled };
}

async function renewDigitalBox(user, draft, client) {
    const { annualSubscriptionFeeNgn: annualFee } = await settingsService.getDigitalBoxFees();
    const box = await digitalBoxService.getDigitalBoxByUserId(user.id);
    if (!box) {
      throw new PurchaseError(409, { error: 'No Digital P.O. Box to renew. Activate one first.' });
    }
    if (box.status === 'CANCELLED') {
      throw new PurchaseError(409, { error: 'This Digital P.O. Box was cancelled and cannot be renewed. Please contact Hotbox support.' });
    }
    const { reference: ref, newBalance: newBal } = await debit(client, user, annualFee, 'RENEW-PBOX', 'Digital box renewal');
    const renewed = await digitalBoxService.renewBox(box.id, { pricePaidNgn: annualFee });
    const newExpiresAt = new Date(renewed.expires_at).toISOString();

    await db.query(`
      INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
      VALUES ($1, 'Digital P.O. Box Renewed Successfully', 'Your Digital P.O. Box subscription and proof-of-address network anchor is active for 365 days.', 'SYSTEM_NOTICE', FALSE, NOW())
    `, [user.id]);

    return {
      message: 'Hotbox Digital P.O. Box renewed successfully for 12 months.',
      expiresAt: newExpiresAt,
      daysRemaining: 365,
      newBalance: newBal,
      reference: ref
    };
}

async function requestGroundTruth(account, draft, client) {
    const userRes = await db.query('SELECT * FROM users WHERE id = $1', [account.id]);
    const user = userRes.rows[0];
    if (!user) throw new PurchaseError(404, { error: 'User not found' });

    const box = await digitalBoxService.getDigitalBoxByUserId(user.id);
    const certificate = await digitalBoxService.getActiveCertificateForUser(user.id);
    const isRenewal = Boolean(certificate) || Boolean(box && box.is_ground_truth_verified);
    const fees = await settingsService.getDigitalBoxFees();
    const verificationFee = isRenewal ? fees.revalidationFeeNgn : fees.doorwayInspectionFeeNgn;
    const { reference: ref, newBalance: newBal } = await debit(client, user, verificationFee, 'GROUND-TRUTH', 'Address verification');
    // Geocode the address under inspection so the record can later be opened in
    // a map application for mail delivery.
    const pcRes = await db.query(
      'SELECT lat, lng FROM postcode_cache WHERE postcode = $1 OR ndaps_code = $1 OR legacy_code = $1 LIMIT 1',
      [user.postcode]
    );
    const geo = pcRes.rows[0] || {};

    // The inspection is queued for an accredited officer. Verification is only
    // granted once the resulting dossier is reviewed and approved.
    await db.query(`
      INSERT INTO verification_records
        (entity_type, entity_id, track, document_type, document_number, status, lat, lng, captured_at)
      VALUES ('user', $1, 'TRACK_A_ADDRESS', 'PHYSICAL_INSPECTION_REPORT', $2, 'PENDING', $3, $4, NOW())
    `, [
      user.id,
      box ? box.box_number : (user.postcode || null),
      geo.lat != null ? Number(geo.lat) : null,
      geo.lng != null ? Number(geo.lng) : null
    ]);

    await db.query(`
      INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
      VALUES ($1, 'Ground-Truthing Inspection Requested', 'Your physical address inspection has been ordered. Your Proof of Address is issued once the inspection report is approved.', 'KYC_APPROVAL', FALSE, NOW())
    `, [user.id]);

    return {
      message: 'Ground-Truthing inspection ordered. Your address will be verified once the inspection report is reviewed.',
      isGroundTruthVerified: false,
      status: 'PENDING',
      newBalance: newBal,
      reference: ref
    };
}

async function activateDigitalBox(user, draft, client) {
    const existing = await digitalBoxService.getDigitalBoxByUserId(user.id);
    if (existing && existing.status === 'CANCELLED') {
      throw new PurchaseError(409, {
        error: 'This Digital P.O. Box was cancelled and cannot be reactivated. Please contact Hotbox support.'
      });
    }
    if (existing) {
      return {
        message: 'Your Digital P.O. Box is already active.',
        alreadyActive: true,
        boxNumber: existing.box_number,
        expiresAt: existing.expires_at ? new Date(existing.expires_at).toISOString() : null
      };
    }

    const certificate = await digitalBoxService.getActiveCertificateForUser(user.id);
    if (!certificate) {
      throw new PurchaseError(409, {
        error: 'A validated Proof of Address is required before a Digital P.O. Box can be issued. Request doorway verification first.',
        reason: 'POA_REQUIRED'
      });
    }

    const fees = await settingsService.getDigitalBoxFees();
    const annualFee = fees.annualSubscriptionFeeNgn;
    const trialDays = Math.max(0, Number(fees.freeTrialDays) || 0);
    const price = trialDays > 0 ? 0 : annualFee;
    const { reference, newBalance } = await debit(client, user, price, 'BOX-ACT', 'Digital box activation');
    const lengthDays = trialDays > 0 ? trialDays : digitalBoxService.BOX_TTL_DAYS;
    const box = await digitalBoxService.issueDigitalBox({
      userId: user.id,
      poaCertificateId: certificate.id,
      issuedBy: trialDays > 0 ? 'TRIAL' : 'USER',
      source: 'CUSTOMER_ACTIVATION',
      pricePaidNgn: price,
      lengthDays
    });

    await db.query(`
      INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
      VALUES ($1, 'Digital P.O. Box Activated', $2, 'SYSTEM_NOTICE', FALSE, NOW())
    `, [
      user.id,
      `Your Digital P.O. Box ${box.box_number} is active. Mail sent to it now reaches you and follows you when you relocate.`
    ]);

    return ({
      message: trialDays > 0
        ? `Your Digital P.O. Box is active on a ${trialDays}-day trial.`
        : 'Your Digital P.O. Box is active.',
      boxNumber: box.box_number,
      expiresAt: box.expires_at ? new Date(box.expires_at).toISOString() : null,
      daysRemaining: trialDays > 0 ? trialDays : 365,
      pricePaidNgn: price,
      isTrial: trialDays > 0,
      newBalance,
      reference
    });
}

async function riderRegistrationFee(user, draft, client) {
    if (!['rider','logistics_partner','ops_admin','admin','super_admin'].includes(user.role)) {
      throw new PurchaseError(403, { error: 'Rider account required.' });
    }
    const rider = (await db.query('SELECT * FROM riders WHERE user_id = $1 FOR UPDATE', [user.id])).rows[0];
    if (!rider) {
      throw new PurchaseError(404, { error: 'Rider profile not found for this user.' });
    }

    const { registrationFeeNgn } = await settingsService.getRiderRegistrationFees();
    const fee = Number(registrationFeeNgn) || 0;
    if (fee <= 0) {
      throw new PurchaseError(400, { error: 'No rider registration fee is configured.' });
    }
    if (rider.registration_fee_paid_at) {
      throw new PurchaseError(409, { error: 'Your rider registration fee has already been paid.' });
    }
    const { reference, newBalance } = await debit(client, user, fee, 'RIDER-REG', 'Rider registration fee');
      await client.query(
        'UPDATE riders SET registration_fee_paid_at = NOW(), updated_at = NOW() WHERE id = $1',
        [rider.id]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'RIDER_REGISTRATION_FEE_PAID', 'rider', $2, $3)`,
        [user.id, rider.id, JSON.stringify({ amountNgn: fee, reference })]
      );
    return {
      message: 'Rider registration fee paid.',
      reference,
      newBalance,
      registrationFeePaid: true
    };
}

const actions = { booking, renewDigitalBox, requestGroundTruth, activateDigitalBox, riderRegistrationFee };

async function purchase(kind, user, draft, client) {
  if (!Object.hasOwn(actions, kind)) throw new PurchaseError(400, { error: 'Unknown service.' });
  await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
  return actions[kind](user, draft, client);
}

function handlePurchase(kind) {
  return async (req, res, next) => {
    try {
      const data = await db.transaction(client => purchase(kind, req.user, req.validatedBody || req.body, client));
      if (kind === 'booking' || (kind === 'activateDigitalBox' && !data.alreadyActive)) res.status(201);
      res.json(data);
    } catch (error) {
      if (error instanceof PurchaseError) return res.status(error.status).json(error.details);
      next(error);
    }
  };
}

module.exports = { actions, purchase, handlePurchase, PurchaseError, SIZE_PRICES_NGN, clampQuantity };
