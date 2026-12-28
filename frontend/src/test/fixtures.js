import { afterEach, vi, expect, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, configure, cleanup } from '@testing-library/react';

configure({ asyncUtilTimeout: 10000 });
export const click = node => fireEvent.click(node);
export const button = name => screen.getByRole('button', { name });
export const title = (name, index = 0) => screen.getAllByTitle(name)[index];
export const change = (node, value) => fireEvent.change(node, { target: { value } });
export const input = (placeholder, value) => change(screen.getByPlaceholderText(placeholder), value);
export const select = (index, value) => change(screen.getAllByRole('combobox')[index], value);

export const date = '2025-05-14T12:00:00Z';
export const user = { id: 'user-1', name: 'Amina Test', email: 'amina@example.invalid', phone: '08000000001', postcode: 'FC-01-A03-FK-01', role: 'ops_admin' };
export const hub = { id: 'hub-1', name: 'Central Depot', postcode: user.postcode, address: '7 Main Road', city: 'Abuja', state: 'FCT', lat: 9.04, lng: 7.48, phone: user.phone, status: 'active' };
export const shipment = { id: 'parcel-1', tracking_code: 'HB-9001', status: 'READY_FOR_COLLECTION', service_type: 'DOOR_TO_HUB',
  sender_name: 'Ada Test', sender_phone: user.phone, sender_postcode: user.postcode, recipient_name: 'Emeka Test',
  recipient_phone: '08000000002', recipient_postcode: user.postcode, destination_hub_name: hub.name, destination_hub_id: hub.id,
  size: 'small', weight_kg: 2, pricing_total_ngn: 1500, created_at: date, updated_at: date };
export const failure = (error = 'Request declined', status = 409) => ({ error, statusCode: status });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('confirm', vi.fn(() => true));
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('print', vi.fn());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => {}) } });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  delete navigator.clipboard;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Keep apiFetch, request serialization, and response handling in the test.
export function mockApi(handler) {
  const requests = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    const path = String(url).replace(/^.*\/api\/v1\//, '');
    const method = options.method || 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    requests.push({ path, method, body });
    const data = await handler(path, body, method);
    const status = data?.statusCode ?? 200;
    return { ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data),
      blob: async () => new Blob([JSON.stringify(data)]), headers: new Headers() };
  }));
  return {
    requests,
    async sent(path, body, method) {
      const match = { path: typeof path === 'string' ? path : expect.stringMatching(path) };
      if (body) match.body = expect.objectContaining(body);
      if (method) match.method = method;
      await waitFor(() => expect(requests).toContainEqual(expect.objectContaining(match)));
    }
  };
}
