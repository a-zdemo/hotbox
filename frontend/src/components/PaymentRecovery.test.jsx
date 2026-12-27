import React from 'react';
import { render, fireEvent, screen, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { apiFetch } from '../lib/api';
import PaymentRecovery from './PaymentRecovery';

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }));
const reference = 'HBX-123';
const pending = { reference, status: 'credited', purpose: 'activateDigitalBox', newBalance: 5800 };
const respond = body => ({ ok: true, json: async () => body });
afterEach(() => { cleanup(); vi.resetAllMocks(); sessionStorage.clear(); });

it('recovers a funded activation after reload and sends exactly one explicit retry', async () => {
  const balance = vi.fn();
  apiFetch.mockResolvedValueOnce(respond({ receipts: [pending] }))
    .mockResolvedValueOnce(respond({ ...pending, status: 'completed', newBalance: 800 }));
  render(<PaymentRecovery onBalance={balance} />);
  expect(await screen.findByText('Wallet credited. Activation pending.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Finish activation' }));
  expect(await screen.findByText('Payment confirmed')).toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledTimes(2);
  expect(apiFetch).toHaveBeenLastCalledWith('/api/v1/wallets/topup', {
    method: 'POST', body: JSON.stringify({ gatewayReference: reference, retry: true })
  });
  expect(balance).toHaveBeenCalledWith(800);
});

it('does not repeat a booking automatically after a lost response', async () => {
  sessionStorage.setItem('hotbox_payment_return', JSON.stringify({ reference, status: 'success' }));
  apiFetch.mockRejectedValueOnce(new Error('offline'));
  render(<PaymentRecovery onBalance={vi.fn()} />);
  expect(await screen.findByText('Payment confirmation pending')).toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('hotbox_payment_return')).toContain(reference);
});
