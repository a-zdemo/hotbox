const { randomUUID } = require('node:crypto');
const cors = require('cors');
const logger = require('../lib/logger');
const production = process.env.NODE_ENV === 'production';
const cookieName = production ? '__Host-hotbox' : 'hotbox_session';
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: production, path: '/' };

function requestContext(req, res, next) {
  const requestId = randomUUID();
  res.set('X-Request-ID', requestId);
  res.set('Cache-Control', 'no-store');
  req.requestId = requestId;
  const json = res.json.bind(res);
  res.json = data => {
    if (res.statusCode < 400) return json(data);
    if (res.statusCode >= 500) {
      logger.error('Request failed', { requestId, status: res.statusCode, route: req.route?.path || 'api' });
      return json({ error: 'Service temporarily unavailable. Please try again.', code: 'SERVICE_ERROR', requestId });
    }
    return json({ ...data, code: data?.code || 'HTTP_' + res.statusCode, requestId });
  };
  next();
}

function browserPolicy() {
  const origins = new Set();
  for (const entry of [process.env.APP_BASE_URL, process.env.RENDER_EXTERNAL_URL,
    ...(process.env.CORS_ORIGINS || '').split(',')]) {
    if (!entry?.trim()) continue;
    const url = new URL(entry.trim());
    if (!['http:', 'https:'].includes(url.protocol) || (production && url.protocol !== 'https:') ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      throw new Error('Configure exact trusted web origins');
    origins.add(url.origin);
  }
  const allow = cors({ origin: true, credentials: true });
  return (req, res, next) => {
    const origin = req.headers.origin;
    const local = (production ? 'https://' : req.protocol + '://') + req.get('host');
    if (origin && origin !== local && !origins.has(origin))
      return res.status(403).json({ error: 'Untrusted origin.' });

    req.webSession = (req.headers.cookie || '').split(/;\s*/)
      .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    const web = Boolean(origin || req.webSession || req.headers['sec-fetch-site']);
    const write = !['GET','HEAD','OPTIONS'].includes(req.method);
    // Custom header requires a CORS preflight. Untrusted origins are rejected above.
    if (web && write && req.get('X-Hotbox-Client') !== 'web')
      return res.status(403).json({ error: 'Refresh the page and try again.' });
    return origin ? allow(req, res, next) : next();
  };
}
module.exports = { browserPolicy, requestContext, cookieName, cookieOptions };
