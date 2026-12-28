import { render, screen, waitFor, act, renderHook } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { mockApi, button, click, change, date, shipment, hub, user, failure } from './fixtures';
import useBookingModal from '../components/operations/useBookingModal';
import WalletTab from '../components/customer/WalletTab';
import { ensureWalletFunds } from '../lib/walletFunding';

const customer = { ...user, role:'customer' };
const booking = { isOpen:true, currentUser:customer, hubs:[hub], prefilledSender:{ ...user, address:hub.address },
  prefilledRecipient:{ ...user, address:'2 Main Road', hubId:hub.id } };
it('requests only the quote shortfall and does not book after checkout fails', async () => {
  const { requests, sent } = mockApi(path => path === 'wallets/me' ? { wallet:{ balance:1250.75 } } :
    path.startsWith('shipments/quote') ? { priceNgn:2750 } : failure('Checkout unavailable'));
  const done = vi.fn();
  const { result } = renderHook(() => useBookingModal({ ...booking, onBookSuccess:done }));
  act(() => result.current.setPackageDescription('Books'));
  await act(() => result.current.handleBooking());
  await sent('payments/checkout', { amountNgn:'1499.25', email:user.email, resume:expect.objectContaining({
    kind:'booking', draft:expect.objectContaining({ packageDescription:'Books', destinationHubId:hub.id })
  }) });
  expect(result.current.error).toBe('Checkout unavailable');
  expect(requests.some(r => r.path === 'shipments/book')).toBe(false);
  expect(done).not.toHaveBeenCalled();
});
it('does not call checkout when the balance already covers the required amount', async () => {
  const { requests } = mockApi(() => failure('Offline'));
  await expect(ensureWalletFunds({ requiredAmount:200, balance:250 })).resolves.toBe(250);
  expect(requests).toHaveLength(0);
  await expect(ensureWalletFunds({ requiredAmount:200, balance:80, email:user.email })).rejects.toThrow('Offline');
  expect(requests[0].body.amountNgn).toBe('120.00');
});
it('lists account activity and validates top-ups before checkout', async () => {
  const toast = vi.fn(), refresh = vi.fn();
  const transactions = ['WALLET_TOPUP','BOOKING_PAYMENT','DISPUTE_REFUND','HUB_COMMISSION','RIDER_PAYOUT','OTHER'].map((transaction_type,i) => ({
    id:'txn'+i, transaction_type, amount_ngn:200, balance_after_ngn:800, created_at:date, tracking_code:shipment.tracking_code,
    status:['COMPLETED','PENDING','FAILED'][i%3] }));
  const { sent, requests } = mockApi(() => failure('Offline'));
  render(<WalletTab wallet={{ balance:800 }} transactions={transactions} currentUser={customer} showToast={toast} fetchCustomerData={refresh} />);
  expect(screen.getByText(/Cancellation Refund/)).toBeVisible();
  change(screen.getByDisplayValue('5000'),'0');
  click(button(/Top Up/));
  expect(toast).toHaveBeenCalledWith(expect.stringMatching(/valid top-up/),'error');
  expect(requests).toHaveLength(0);
  click(button(/\+10k/));
  click(button(/Top Up/));
  await sent('payments/checkout',{ amountNgn:'10000.00', metadata:{ reason:'wallet_topup' } });
  await waitFor(() => expect(toast).toHaveBeenCalledWith('Offline','error'));
  click(button(/Refresh/));
  expect(refresh).toHaveBeenCalledOnce();
});
it.each(['Sender','Recipient'])('handles short, unknown, unverified and valid %s locations', async party => {
  mockApi(path => path.includes('unknown') ? failure('Unknown',404) : path.includes('unverified') ? { message:'Pending verification' } :
    { hasVerifiedPostcode:true, ndaps_code:hub.postcode, full_address:hub.address, lat:9, lng:7, hubs:[hub] });
  const { result } = renderHook(() => useBookingModal({ ...booking, currentUser:user }));
  const lookup = value => act(async () => { await result.current['resolve'+party+'Code'](value,true); });
  const field = party.toLowerCase();
  await lookup('');
  await lookup('a');
  await lookup('unknown');
  expect(result.current[field+'NoPostcodeWarning']).toMatch(/postcode/i);
  await lookup('unverified');
  expect(result.current[field+'NoPostcodeWarning']).toBe('Pending verification');
  await lookup('central');
  expect(result.current[field+'Address']).toBe(hub.address);
  expect(result.current[field+'NoPostcodeWarning']).toBeNull();
  await act(() => result.current.handleSelectRecipientArea(hub));
  expect(result.current.recipientPostcode).toBe(hub.postcode);
  expect(result.current.destinationHubId).toBe(hub.id);
});
