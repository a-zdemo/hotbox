import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('./api', () => ({ apiFetch: vi.fn() }));

import { apiFetch } from './api';
import {
  readStoredIntent,
  clearStoredIntent,
  capturePaymentReturn,
  readPaymentReturn,
  clearPaymentReturn,
  startHostedCheckout,
  runPaymentResume
} from './hostedCheckout';

describe('hosted checkout storage', () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.clearAllMocks();
  });

  it('returns no intent when nothing is stored', () => {
    expect(readStoredIntent()).toBeNull();
  });

  it('reads back a stored intent and clears it', () => {
    const intent = {
      reference: 'HBX-1',
      amountNgn: 5000,
      resume: { kind: 'renewDigitalBox' },
      startedAt: 1
    };
    sessionStorage.setItem('hotbox_payment_intent', JSON.stringify(intent));

    expect(readStoredIntent()).toEqual(intent);
    clearStoredIntent();
    expect(readStoredIntent()).toBeNull();
  });

  it('captures a successful payment return and cleans the URL', () => {
    window.history.replaceState({}, '', '/?payment=success&reference=HBX-123');

    const record = capturePaymentReturn();

    expect(record).toEqual({ status: 'success', reference: 'HBX-123' });
    expect(window.location.search).toBe('');
    expect(readPaymentReturn()).toEqual(record);
    clearPaymentReturn();
    expect(readPaymentReturn()).toBeNull();
  });

  it('captures a cancelled payment return', () => {
    window.history.replaceState({}, '', '/?payment=cancel&reference=HBX-9');

    expect(capturePaymentReturn()).toEqual({ status: 'cancel', reference: 'HBX-9' });
  });

  it('ignores a URL without a payment marker', () => {
    window.history.replaceState({}, '', '/?reset=abc');

    expect(capturePaymentReturn()).toBeNull();
    expect(readPaymentReturn()).toBeNull();
  });

  it('rejects when the checkout endpoint refuses the request', async () => {
    apiFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'A valid payment amount is required.' })
    });

    await expect(
      startHostedCheckout({ email: 'payer@example.com', amountNgn: 0 })
    ).rejects.toThrow('A valid payment amount is required.');
  });

  it('falls back to the stored intent reference when the callback omits it', () => {
    sessionStorage.setItem('hotbox_payment_intent', JSON.stringify({ reference: 'HBX-FALLBACK' }));
    window.history.replaceState({}, '', '/?payment=success');

    expect(capturePaymentReturn()).toEqual({ status: 'success', reference: 'HBX-FALLBACK' });
  });
});

describe('payment recovery', () => {
  const reference = 'HBX-1';
  beforeEach(() => {
    sessionStorage.clear();
    vi.resetAllMocks();
    sessionStorage.setItem('hotbox_payment_return', JSON.stringify({ reference, status: 'success' }));
  });
  it.each(['activateDigitalBox', 'renewDigitalBox', 'booking', 'riderRegistrationFee', 'requestGroundTruth'])(
    'resumes %s by reference only after a lost response', async purpose => {
      const result = { reference, purpose, status: 'completed', newBalance: 350 };
      apiFetch.mockRejectedValueOnce(new Error('connection lost'))
        .mockResolvedValueOnce({ ok: true, json: async () => ({ ...result, status: 'credited' }) })
        .mockResolvedValueOnce({ ok: true, json: async () => result });
      await expect(runPaymentResume(reference)).rejects.toThrow('connection lost');
      expect((await runPaymentResume(readPaymentReturn().reference)).status).toBe('credited');
      expect(readPaymentReturn()?.reference).toBe(reference);
      expect(await runPaymentResume(reference, true)).toEqual(result);
      expect(apiFetch).toHaveBeenLastCalledWith('/api/v1/wallets/topup', {
        method: 'POST', body: JSON.stringify({ gatewayReference: reference, retry: true })
      });
      expect(readPaymentReturn()).toBeNull();
    }
  );
  it('preserves the marker for a mismatched receipt', async () => {
    apiFetch.mockResolvedValue({ ok: true, json: async () => ({ status: 'completed', reference: 'other' }) });
    await expect(runPaymentResume(reference)).rejects.toThrow();
    expect(readPaymentReturn()?.reference).toBe(reference);
  });
});
