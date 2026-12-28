import { it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { mockApi, failure, user } from './fixtures';
import useApiKeys from '../components/enterprise/useApiKeys';
import useWebhooks from '../components/enterprise/useWebhooks';
import useBilling from '../components/enterprise/useBilling';
import useCompanySettings from '../components/enterprise/useCompanySettings';
import useAddressBook from '../components/enterprise/useAddressBook';
import useKycVerify from '../components/enterprise/useKycVerify';

const submit = { preventDefault:vi.fn() };
const endpoint = { id:'endpoint', target_url:'https://example.invalid/hooks' };
const invoice = { id:'bill', invoice_number:'INV', total_amount_ngn:100 };
const actions = [
  [useApiKeys, 'handleGenerateKey', submit],
  [useApiKeys, 'handleRevokeKey', 'key', 'Key name'],
  [useApiKeys, 'handleDeleteKey', 'key', 'Key name'],
  [useWebhooks, 'handleRegisterWebhook', submit],
  [useWebhooks, 'handleTestPing', endpoint],
  [useWebhooks, 'handleToggleWebhook', endpoint],
  [useWebhooks, 'handleDeleteWebhook', endpoint],
  [useAddressBook, 'handleCreateAddress', submit],
  [useAddressBook, 'handleDeleteAddress', 'addr', 'Address'],
  [useAddressBook, 'handleSetDefaultAddress', 'addr'],
  [useCompanySettings, 'handleRemoveStaff', user.id, user.name],
  [useBilling, 'handleSettleInvoice', invoice],
  [useKycVerify, 'handleKycVerify', submit]
];
for (const [useAction, action, ...args] of actions) {
  it(action + ' reports a rejected request without refreshing or repeating it', async () => {
    const { requests } = mockApi(() => failure('Change refused'));
    const refresh = vi.fn();
    const { result } = renderHook(() => useAction({ fetchEnterpriseData:refresh, webhooks:[endpoint], setWebhooks:vi.fn() }));
    if (/Delete|Revoke|Remove|Settle/.test(action)) {
      confirm.mockReturnValueOnce(false);
      await act(() => result.current[action](...args));
      expect(requests).toHaveLength(0);
    }
    await act(() => result.current[action](...args));
    expect(alert).toHaveBeenCalledWith(expect.stringContaining('Change refused'));
    expect(requests).toHaveLength(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(result.current.loading).not.toBe(true);
  });
}
it('requires an HTTP endpoint and at least one selected event', async () => {
  const { requests } = mockApi(() => ({}));
  const { result } = renderHook(() => useWebhooks({}));
  act(() => result.current.setNewWebhookUrl('not a url'));
  await act(() => result.current.handleRegisterWebhook(submit));
  expect(alert).toHaveBeenCalledWith(expect.stringContaining('valid URL'));
  act(() => {
    result.current.setNewWebhookUrl(endpoint.target_url);
    result.current.selectedWebhookEvents.forEach(id => result.current.toggleEventSelection(id));
  });
  await act(() => result.current.handleRegisterWebhook(submit));
  expect(alert).toHaveBeenCalledWith(expect.stringContaining('at least one event'));
  expect(requests).toHaveLength(0);
});
it('validates operator invitations and reports rejected settings changes', async () => {
  const { requests } = mockApi(() => failure('Not saved'));
  const { result } = renderHook(() => useCompanySettings({}));
  await act(() => result.current.handleAddStaff(submit));
  expect(requests).toHaveLength(0);
  act(() => result.current.setNewStaffForm(user));
  await act(() => result.current.handleAddStaff(submit));
  expect(alert).toHaveBeenCalledWith(expect.stringContaining('Not saved'));
  await act(() => result.current.handleSaveSettings(submit));
  expect(result.current.settingsFeedback).toMatchObject({ type:'error', message:'Not saved' });
});
