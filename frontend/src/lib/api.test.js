import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { apiFetch, resolveApiUrl } from './api';

beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200 })));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it('sends cookies and the browser marker for API requests without replacing fetch', async () => {
  const original = window.fetch;
  await apiFetch('/api/v1/test', { method: 'POST', body: '{}' });
  const options = original.mock.calls[0][1];
  expect(options.credentials).toBe('include');
  expect(options.headers.get('x-hotbox-client')).toBe('web');
  expect(options.headers.get('content-type')).toBe('application/json');
  expect(options.headers.has('authorization')).toBe(false);
  expect(window.fetch).toBe(original);
});

it('resolves a configured API origin', async () => {
  vi.stubEnv('VITE_API_BASE', 'https://api.example.com/');
  const client = await import('./api');
  await client.apiFetch('/api/test');
  expect(fetch.mock.calls[0][0]).toBe('https://api.example.com/api/test');
  expect(resolveApiUrl('https://example.org')).toBe('https://example.org');
});

it.each(['/images/test', 'https://example.org/api/test'])('rejects unrelated destinations %s', async path => {
  await expect(apiFetch(path)).rejects.toThrow('destination');
  expect(fetch).not.toHaveBeenCalled();
});

it('preserves multipart headers and forwards cancellation', async () => {
  const controller = new AbortController();
  await apiFetch('/api/test', { method: 'POST', body: new FormData(), signal: controller.signal });
  const options = fetch.mock.calls[0][1];
  expect(options.headers.has('content-type')).toBe(false);
  controller.abort();
  expect(options.signal.aborted).toBe(true);
});

it('only expires the session for protected responses', async () => {
  fetch.mockResolvedValue({ status: 401 });
  const expired = vi.fn();
  window.addEventListener('hotbox:unauthorized', expired);
  try {
    for (const endpoint of ['login','register','me']) await apiFetch('/api/v1/auth/' + endpoint);
    expect(expired).not.toHaveBeenCalled();
    await apiFetch('/api/v1/wallets');
    expect(expired).toHaveBeenCalledOnce();
  } finally { window.removeEventListener('hotbox:unauthorized', expired); }
});
