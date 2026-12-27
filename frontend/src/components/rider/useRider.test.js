import { it, expect, vi, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useRiderLocation } from './useRiderLocation';
import { useRiderJobs } from './useRiderJobs';
import { apiFetch } from '../../lib/api';

vi.mock('../../lib/api', () => ({ apiFetch: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('only starts on request and releases a denied watch', () => {
  const geo = { watchPosition: vi.fn(() => 9), clearWatch: vi.fn() };
  vi.stubGlobal('navigator', { geolocation: geo });
  const { result } = renderHook(useRiderLocation);
  expect(geo.watchPosition).not.toHaveBeenCalled();
  act(() => result.current.toggle());
  const [success, failure] = geo.watchPosition.mock.calls[0];
  act(() => success({ coords: { accuracy: 8 } }));
  expect(result.current.status).toContain('8 m');
  act(() => failure({ code: 1 }));
  expect(result.current.status).toMatch(/denied/);
  expect(geo.clearWatch).toHaveBeenCalledWith(9);
});

it('coalesces repeated claims and aborts on unmount', () => {
  apiFetch.mockReturnValue(new Promise(() => {}));
  const { result, unmount } = renderHook(() => useRiderJobs({}));
  act(() => {
    result.current.handleClaimJob({ id: 'one' });
    result.current.handleClaimJob({ id: 'one' });
  });
  expect(apiFetch).toHaveBeenCalledOnce();
  const signal = apiFetch.mock.calls[0][1].signal;
  unmount();
  expect(signal.aborted).toBe(true);
});
