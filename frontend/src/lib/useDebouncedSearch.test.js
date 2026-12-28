import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import useDebouncedSearch from './useDebouncedSearch';

afterEach(() => vi.useRealTimers());

it('settles only the most recent query and clears immediately', () => {
  vi.useFakeTimers();
  const { result, rerender, unmount } = renderHook(value => useDebouncedSearch(value, 300), { initialProps:'' });
  rerender('North');
  act(() => vi.advanceTimersByTime(150));
  rerender(' North depot ');
  act(() => vi.advanceTimersByTime(299));
  expect(result.current).toBe('');
  act(() => vi.advanceTimersByTime(1));
  expect(result.current).toBe('North depot');
  rerender('South');
  rerender('');
  expect(result.current).toBe('');
  act(() => vi.advanceTimersByTime(300));
  expect(result.current).toBe('');
  rerender('Central');
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
