import { apiFetch } from './api';

const INTENT_KEY = 'hotbox_payment_intent';
const RETURN_KEY = 'hotbox_payment_return';

export function readStoredIntent() {
  try {
    const raw = sessionStorage.getItem(INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

export function clearStoredIntent() {
  try {
    sessionStorage.removeItem(INTENT_KEY);
  } catch (e) {}
}

function storeIntent(intent) {
  try {
    sessionStorage.setItem(INTENT_KEY, JSON.stringify(intent));
  } catch (e) {}
}

// Starts the Paystack hosted checkout. The browser is redirected to Paystack
// and returns with ?payment=success&reference=... The intent (including any
// action to resume afterwards) is persisted before the redirect.
export async function startHostedCheckout({ email, amountNgn, metadata = {}, resume = null }) {
  const res = await apiFetch('/api/v1/payments/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, amountNgn: Number(amountNgn).toFixed(2), metadata, resume })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Could not start the secure checkout. Please try again.');
  }
  if (!data.authorizationUrl) {
    throw new Error('The payment gateway did not return a checkout link. Please try again.');
  }

  storeIntent({ reference: data.reference });

  window.location.assign(data.authorizationUrl);

  // The page is navigating away. Never settle so callers cannot accidentally
  // continue their flow on the old page after the redirect starts.
  return new Promise(() => {});
}

// Reads the payment marker from the current URL and stores it so the wallet
// can be credited once a session is available (including after a fresh login).
export function capturePaymentReturn() {
  try {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('payment');
    if (!status) return null;
    let reference = params.get('reference');
    if (!reference) {
      const intent = readStoredIntent();
      reference = intent && intent.reference ? intent.reference : '';
    }
    if (!reference) return null;
    const record = { status, reference };
    sessionStorage.setItem(RETURN_KEY, JSON.stringify(record));
    window.history.replaceState({}, '', window.location.pathname);
    return record;
  } catch (e) {
    return null;
  }
}

export function readPaymentReturn() {
  try {
    const raw = sessionStorage.getItem(RETURN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

export function clearPaymentReturn() {
  try {
    sessionStorage.removeItem(RETURN_KEY);
  } catch (e) {}
}

// Only the server can advance a receipt. Never repost a draft on a callback.
export async function runPaymentResume(reference, retry = false) {
  const res = await apiFetch('/api/v1/wallets/topup', {
    method: 'POST', body: JSON.stringify({ gatewayReference: reference, retry })
  });
  const data = await res.json();
  if (!res.ok || data.reference !== reference || !['credited','completed'].includes(data.status))
    throw new Error(data.error || 'Confirmation unavailable.');
  if (data.status === 'completed') {
    clearPaymentReturn();
    if (readStoredIntent()?.reference === reference) clearStoredIntent();
  }
  return data;
}
