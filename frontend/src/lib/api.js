const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
export const resolveApiUrl = path => path.startsWith('/api/') ? API_BASE + path : path;
export const getAuthHeaders = (extra = {}) => ({ ...extra });

// Older WebViews have AbortController but lack AbortSignal.any.
function requestSignal(external, timeoutMs) {
  if (external?.aborted) return external;
  if (AbortSignal.timeout && AbortSignal.any) {
    const timeout = AbortSignal.timeout(timeoutMs);
    return external ? AbortSignal.any([external, timeout]) : timeout;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort(external.reason);
  const timer = setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), timeoutMs);
  external?.addEventListener('abort', cancel, { once: true });
  controller.signal.addEventListener('abort', () => {
    clearTimeout(timer);
    external?.removeEventListener('abort', cancel);
  }, { once: true });
  return controller.signal;
}

export async function apiFetch(path, { timeoutMs = 30000, ...options } = {}) {
  const url = resolveApiUrl(path);
  const target = new URL(url, window.location.origin);
  const base = new URL(API_BASE || window.location.origin, window.location.origin);
  if (target.origin !== base.origin || !target.pathname.startsWith('/api/'))
    throw new Error('Unexpected API destination.');
  const headers = new Headers(options.headers);
  headers.set('X-Hotbox-Client', 'web');
  if (typeof options.body === 'string' && !headers.has('Content-Type'))
    headers.set('Content-Type', 'application/json');
  const signal = requestSignal(options.signal, timeoutMs);
  const response = await window.fetch(url, { ...options, signal, credentials: 'include', headers });
  if (response.status === 401 && !/\/auth\/(login|register|me)$/.test(target.pathname))
    window.dispatchEvent(new CustomEvent('hotbox:unauthorized'));
  return response;
}

export default apiFetch;
