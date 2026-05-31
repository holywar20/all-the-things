// server/auth.js — auth endpoint handlers
// ───────────────────────────────────────────────────────────────────────────
//   POST /auth/session   body: { code, verifier }
//     Server-side code exchange against Google's token endpoint, verify the
//     returned JWT, allowlist-check the email, set HttpOnly cookie carrying
//     the JWT, return { identity: { email } }.
//
//   POST /auth/logout    clears the cookie.
//
//   GET  /auth/me        reads the cookie, verifies, returns identity or 401.
//
// Cookie name: __att_session
// Attributes:  HttpOnly; SameSite=Strict; Path=/; Max-Age={token's remaining ttl}
//              Secure is added only when the request was over TLS (so the dev
//              cookie works over plain http://localhost:3001 — production
//              behind an HTTPS reverse proxy gets Secure automatically via
//              the X-Forwarded-Proto check).
// ───────────────────────────────────────────────────────────────────────────

import { verifyIdToken, isAllowed } from './auth-verify.js';

const COOKIE_NAME    = '__att_session';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const MAX_BODY       = 100_000;

const CLIENT_ID = process.env.ATT_OAUTH_CLIENT_ID
  || '797023894441-auaeg1o4i4vibh4ur2qllujloqq5foec.apps.googleusercontent.com';

// Google's "Web application" client type requires the client secret on the
// token exchange even when PKCE is used. The secret stays server-side; the
// browser never sees it. No default — fail-closed if unset.
const CLIENT_SECRET = process.env.ATT_OAUTH_CLIENT_SECRET || null;
export const HAS_CLIENT_SECRET = Boolean(CLIENT_SECRET);

// ─── io helpers ────────────────────────────────────────────────────────────
function respond(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...headers,
  });
  res.end(JSON.stringify(body, null, 2) + '\n');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.setEncoding('utf-8');
    req.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_BODY) {
        req.destroy();
        reject(Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' }));
      }
    });
    req.on('end', () => {
      if (!buf) return resolve(undefined);
      try { resolve(JSON.parse(buf)); }
      catch (err) { reject(Object.assign(err, { code: 'INVALID_JSON' })); }
    });
    req.on('error', reject);
  });
}

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  const xfp = req.headers['x-forwarded-proto'];
  if (typeof xfp === 'string' && xfp.split(',')[0].trim() === 'https') return true;
  return false;
}

function setSessionCookie(res, req, jwt, maxAgeSec) {
  const parts = [
    `${COOKIE_NAME}=${jwt}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, req) {
  const parts = [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
  ];
  if (isHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Exposed so the middleware module can share the cookie name without
// re-declaring it.
export function parseSessionCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${COOKIE_NAME}=`)) continue;
    return trimmed.slice(COOKIE_NAME.length + 1);
  }
  return null;
}

// ─── POST /auth/session ────────────────────────────────────────────────────
async function exchangeCodeWithGoogle({ code, verifier }, redirectUri) {
  const body = new URLSearchParams({
    grant_type:    'authorization_code',
    code,
    client_id:     CLIENT_ID,
    client_secret: CLIENT_SECRET,
    redirect_uri:  redirectUri,
    code_verifier: verifier,
  });

  const res = await fetch(TOKEN_ENDPOINT, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
  });

  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error(`token endpoint non-JSON: ${text.slice(0, 200)}`); }
  if (!res.ok) {
    throw new Error(`token endpoint failed: HTTP ${res.status} ${JSON.stringify(data)}`);
  }
  return data;     // { id_token, access_token, expires_in, ... }
}

async function handleSession(req, res) {
  if (!CLIENT_SECRET) {
    return respond(res, 503, {
      error:  'Service Unavailable',
      detail: 'ATT_OAUTH_CLIENT_SECRET env var is not configured on the server. Set it from Google Cloud Console (OAuth client → Client secret) and restart.',
    });
  }

  let body;
  try { body = await readJsonBody(req); }
  catch (err) {
    const status = err.code === 'BODY_TOO_LARGE' ? 413 : 400;
    return respond(res, status, { error: 'Bad Request', detail: err.message });
  }
  if (!body || typeof body.code !== 'string' || typeof body.verifier !== 'string') {
    return respond(res, 400, {
      error:  'Bad Request',
      detail: 'body must be { code: string, verifier: string }',
    });
  }

  // Reconstruct the redirect_uri the client originally used. Google's token
  // endpoint requires an exact match. We compute it from the request's
  // host + scheme, mirroring what `${location.origin}/` produces in-browser.
  const host   = req.headers.host;
  const scheme = isHttps(req) ? 'https' : 'http';
  if (!host) {
    return respond(res, 400, { error: 'Bad Request', detail: 'missing Host header' });
  }
  const redirectUri = `${scheme}://${host}/`;

  let tokenResp;
  try { tokenResp = await exchangeCodeWithGoogle(body, redirectUri); }
  catch (err) {
    return respond(res, 502, { error: 'Bad Gateway', detail: err.message });
  }

  const jwt = tokenResp.id_token;
  if (!jwt) {
    return respond(res, 502, { error: 'Bad Gateway', detail: 'no id_token from Google' });
  }

  let payload;
  try { payload = await verifyIdToken(jwt); }
  catch (err) {
    return respond(res, 401, {
      error:  'Unauthorized',
      detail: `jwt verification failed: ${err.message}`,
    });
  }

  if (!isAllowed(payload.email)) {
    return respond(res, 403, { error: 'Forbidden', detail: 'email not on allowlist' });
  }

  const now    = Math.floor(Date.now() / 1000);
  const maxAge = Math.max(60, payload.exp - now);
  setSessionCookie(res, req, jwt, maxAge);

  return respond(res, 200, { identity: { email: payload.email } });
}

// ─── POST /auth/logout ─────────────────────────────────────────────────────
function handleLogout(req, res) {
  clearSessionCookie(res, req);
  return respond(res, 200, { ok: true });
}

// ─── GET /auth/me ──────────────────────────────────────────────────────────
async function handleMe(req, res) {
  const jwt = parseSessionCookie(req);
  if (!jwt) return respond(res, 401, { error: 'Unauthorized', detail: 'no session' });

  let payload;
  try { payload = await verifyIdToken(jwt); }
  catch (err) {
    clearSessionCookie(res, req);
    return respond(res, 401, { error: 'Unauthorized', detail: err.message });
  }
  if (!isAllowed(payload.email)) {
    clearSessionCookie(res, req);
    return respond(res, 403, { error: 'Forbidden', detail: 'email not on allowlist' });
  }
  return respond(res, 200, { identity: { email: payload.email } });
}

// ─── routing entry ─────────────────────────────────────────────────────────
export async function handle(req, res, path) {
  if (path === '/auth/session' && req.method === 'POST') return handleSession(req, res);
  if (path === '/auth/logout'  && req.method === 'POST') return handleLogout(req, res);
  if (path === '/auth/me'      && (req.method === 'GET' || req.method === 'HEAD')) {
    return handleMe(req, res);
  }
  return respond(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET, POST' });
}
