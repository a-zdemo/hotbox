const db = require('../config/db');
const { normalizePostcode, resolvePostcode } = require('./postcodeService');
const digitalBoxService = require('./digitalBoxService');
const notificationService = require('./notificationService');
const { normalizePhone } = require('../lib/phone');

async function updateProfile(userId, body) {
  const alerts = [];
  const { name, email, phone, postcode, notification_preferences, privacy_settings } = body;
  const normalized = postcode ? normalizePostcode(postcode) : null;
  const cleanPostcode = normalized ? (normalized.isNdaps ? normalized.formatted : normalized.code) : (postcode ? String(postcode).trim().toUpperCase() : null);
  // Keep the location lookup and outbound messages out of the write transaction.
  const location = cleanPostcode ? await resolvePostcode(cleanPostcode) : null;
  const updated = await db.transaction(async () => {
    const normalizedPhone = phone ? normalizePhone(phone) : null;
    const existingRes = await db.query('SELECT phone, email, postcode FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const currUser = existingRes.rows[0] || {};

    let phoneVerifiedUpdate = null;
    if (normalizedPhone && currUser.phone && normalizedPhone !== currUser.phone) {
      phoneVerifiedUpdate = false;
    }
    let emailVerifiedUpdate = null;
    if (email && currUser.email && email !== currUser.email) {
      emailVerifiedUpdate = false;
    }

    const result = await db.query(`
      UPDATE users
      SET name = COALESCE($1, name),
          email = COALESCE($2, email),
          phone = COALESCE($3, phone),
          postcode = CASE WHEN $4::text IS NOT NULL THEN $4 ELSE postcode END,
          notification_preferences = COALESCE($5, notification_preferences),
          privacy_settings = COALESCE($6, privacy_settings),
          is_phone_verified = CASE WHEN $7::boolean IS NOT NULL THEN $7 ELSE is_phone_verified END,
          is_email_verified = CASE WHEN $8::boolean IS NOT NULL THEN $8 ELSE is_email_verified END,
          updated_at = NOW()
      WHERE id = $9
      RETURNING id, name, phone, email, role, status, postcode, notification_preferences, privacy_settings, is_phone_verified, is_email_verified, created_at
    `, [name, email, normalizedPhone, cleanPostcode, notification_preferences, privacy_settings, phoneVerifiedUpdate, emailVerifiedUpdate, userId]);

    const updatedUser = result.rows[0];

    // Fetch joined NDAPS metadata
    if (updatedUser?.postcode) {
      const pcRes = location;
      if (pcRes) {
        updatedUser.postcode_neighbourhood = pcRes.neighbourhood;
        updatedUser.postcode_lga = pcRes.lga;
        updatedUser.postcode_state = pcRes.state;
        updatedUser.postcode_description = pcRes.description;
        updatedUser.postcode_zone = pcRes.zone;
        updatedUser.ndaps_code = pcRes.postcode;
        updatedUser.legacy_code = pcRes.legacy_postcode;
        updatedUser.display = pcRes.display;
        updatedUser.compact = pcRes.compact;
      }
    }
    if (cleanPostcode && currUser.postcode && cleanPostcode !== currUser.postcode) {
        const inFlight = await db.query(
          `SELECT * FROM shipments
           WHERE (recipient_phone = $1 OR (recipient_email = $2 AND recipient_email IS NOT NULL))
             AND status IN ('BOOKED', 'IN_TRANSIT_TO_HUB', 'STORED_IN_BAY', 'PICKED_UP_FROM_SENDER') ORDER BY id FOR UPDATE`,
          [currUser.phone, currUser.email || null]
        );

        for (const ship of inFlight.rows) {
          await db.query(
            `UPDATE shipments
             SET recipient_postcode = $1,
                 recipient_address_text = COALESCE($2, recipient_address_text),
                 updated_at = NOW()
             WHERE id = $3`,
            [cleanPostcode, updatedUser.postcode_neighbourhood ? `${updatedUser.postcode_neighbourhood}, ${updatedUser.postcode_state || ''}` : null, ship.id]
          );
          await db.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details)
             VALUES ($1, 'RELOCATION_REROUTE', 'shipment', $2, $3)`,
            [userId, ship.id, { previous: currUser.postcode, current: cleanPostcode }]
          );

          alerts.push({
            shipment: ship,
            oldPostcode: currUser.postcode,
            newPostcode: cleanPostcode,
            reason: 'Resident address relocation update on Hotbox',
            reroutedBy: updatedUser.name
          });
        }

        // Record the forwarding trail in the registry so the history survives
        // independently of the user row. Relocation also moves any standing
        // certificate out of ACTIVE so it can no longer be presented as proof
        // of residence at the old address; the holder revalidates on the next
        // cycle rather than holding a silently false credential.
        const box = await digitalBoxService.getDigitalBoxByUserId(userId);
        if (box) {
          await digitalBoxService.addRelocation(box.id, {
            oldPostcode: currUser.postcode,
            oldAddress: currUser.postcode_neighbourhood || 'Previous Residence',
            newPostcode: cleanPostcode,
            newAddress: updatedUser.postcode_neighbourhood || 'New Verified Address',
            phone: updatedUser.phone,
            changedAt: new Date().toISOString()
          });
        }
        await digitalBoxService.markCertificatesMoved(userId, 'RELOCATION');
        await db.query(
          `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
           VALUES ($1, 'Delivery address updated', 'Your mail now follows your new postcode. Revalidate your Proof of Address certificate to keep it current.', 'SYSTEM_NOTICE', FALSE, NOW())`,
          [userId]
        );
    }
    return updatedUser;
  });
  for (const alert of alerts) {
    try { await notificationService.dispatchDualPartyRerouteAlert(alert); }
    catch { console.warn('Relocation alert delivery failed'); }
  }
  return updated;
}

module.exports = { updateProfile };
