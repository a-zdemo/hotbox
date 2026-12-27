import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/api';

export function useRiderJobs({ setRadarJobs, showToast, loadMyJobs }) {
  const [pending, setPending] = useState({});
  const requests = useRef(new Map());
  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, []);

  async function perform(action, job, message) {
    if (requests.current.has(action)) return;
    const controller = new AbortController();
    requests.current.set(action, controller);
    setPending(prev => ({ ...prev, [action]: job.id }));
    const { signal } = controller;
    try {
      const res = await apiFetch('/api/v1/riders/jobs/' + job.id + '/' + action, { method: 'POST', signal });
      const data = await res.json();
      if (signal.aborted) return;
      if (!res.ok) throw new Error(data.error || 'Could not update this job.');
      if (action === 'accept') setRadarJobs(prev => prev.filter(j => j.id !== job.id));
      showToast?.(message);
      if (action === 'accept') await loadMyJobs(signal);
    } catch (error) {
      if (!signal.aborted) showToast?.(error.message, 'error');
    } finally {
      if (!signal.aborted) {
        requests.current.delete(action);
        setPending(prev => ({ ...prev, [action]: null }));
      }
    }
  }

  return {
    claimingId: pending.accept,
    arrivedId: pending.arrived,
    resendingId: pending['resend-pickup-otp'],
    handleClaimJob: job => perform('accept', job, 'Claimed job ' + job.trackingCode + '. Added to your active route.'),
    handleArrived: job => perform('arrived', job, 'Pickup code sent to the sender by SMS and email.'),
    handleResendPickupOtp: job => perform('resend-pickup-otp', job, 'A fresh pickup code was sent to the sender.')
  };
}
