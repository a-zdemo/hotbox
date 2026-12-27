import React, { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import { capturePaymentReturn, readPaymentReturn, clearPaymentReturn, runPaymentResume } from '../lib/hostedCheckout';

const labels = {
  activateDigitalBox: 'Activation', renewDigitalBox: 'Renewal', booking: 'Booking',
  riderRegistrationFee: 'Rider registration', requestGroundTruth: 'Doorway verification'
};

export default function PaymentRecovery({ onBalance }) {
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const mounted = useRef(true);
  const queue = useRef([]);

  async function check(reference, retry = false) {
    setBusy(true);
    try {
      const result = await runPaymentResume(reference, retry);
      if (!mounted.current) return;
      setReceipt(result);
      // Refresh after the final server response, including a pending credit.
      if (typeof result.newBalance === 'number') onBalance(result.newBalance);
      window.dispatchEvent(new CustomEvent('hotbox:wallet:credited', { detail: result }));
    } catch {
      if (mounted.current) setReceipt(previous => previous?.status === 'credited' ? previous : { reference, status: 'unknown' });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    if (!started.current) {
      started.current = true;
      const pending = capturePaymentReturn() || readPaymentReturn();
      if (pending?.status === 'success') check(pending.reference);
      else {
        if (pending) clearPaymentReturn();
        apiFetch('/api/v1/payments/receipts').then(res => res.ok ? res.json() : null).then(data => {
          if (!mounted.current || !data?.receipts?.length) return;
          queue.current = data.receipts.slice(1);
          setReceipt(data.receipts[0]);
        }).catch(() => {});
      }
    }
    return () => { mounted.current = false; };
  }, []);

  if (!receipt && !busy) return null;
  const done = receipt?.status === 'completed';
  const credited = receipt?.status === 'credited';
  const label = labels[receipt?.purpose] || 'Service';
  return (
    <aside aria-live="polite" className="fixed inset-x-3 bottom-4 sm:left-auto sm:w-96 z-[2100] rounded-2xl bg-white text-slate-900 p-5 shadow-xl border border-emerald-200">
      <h2 className="font-bold">{busy ? 'Checking payment…' : done ? 'Payment confirmed' :
        credited ? 'Wallet credited. ' + label + ' pending.' : 'Payment confirmation pending'}</h2>
      {!busy && <>
        <p className="text-sm mt-1">{done ? receipt.trackingCode ? 'Shipment booked · ' + receipt.trackingCode :
          receipt.message || 'Your wallet has been credited.' : credited ? receipt.reason || 'Finish without a second top-up.' :
          'Check this payment before starting another checkout.'}</p>
        <p className="text-xs mt-2 break-all">Reference {receipt.reference}</p>
        <div className="mt-3 flex gap-3">
          {!done && <button className="bg-emerald-900 text-white rounded-xl p-3 text-sm" onClick={() => check(receipt.reference, credited)}>
            {credited ? 'Finish ' + label.toLowerCase() : 'Check payment'}
          </button>}
          <button className="p-2 text-sm font-semibold" onClick={() => setReceipt(queue.current.shift() || null)}>
            {done ? 'Done' : 'Later'}
          </button>
        </div>
      </>}
    </aside>
  );
}
