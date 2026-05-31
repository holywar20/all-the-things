// server/credentials-routes.js — /api/credentials/* HTTP routes
// ───────────────────────────────────────────────────────────────────────────
//   GET    /api/credentials/<provider>            list connected accounts
//   POST   /api/credentials/<provider>/connect    initiate OAuth
//                                                 → { url, verifier, state }
//   POST   /api/credentials/<provider>/exchange   finish OAuth
//                                                 body: { code, verifier }
//                                                 → { account: { email, scopes, connectedAt } }
//   DELETE /api/credentials/<provider>/<email>    disconnect
//
// State (PKCE verifier + state) is client-held — server returns it from
// /connect, the client stashes in sessionStorage, posts it back on
// /exchange. Mirrors the existing /auth/session login flow. Server is
// stateless between the two requests, so it survives restarts mid-flow.
//
// All routes assume the parent has already gated by session cookie.
// ───────────────────────────────────────────────────────────────────────────

import { verifyIdToken } from './auth-verify.js';
import {
  generatePkce, buildConsentUrl, exchangeAuthCode,
  SCOPES_BY_PROVIDER, HAS_GOOGLE_OAUTH,
} from './google-oauth.js';
import {
  listAccounts, storeCredential, removeCredential,
} from './credentials.js';

const MAX_BODY = 100_000;
const ROUTE_RE = /^\/api\/credentials\/([^/]+)(?:\/(.+?))?\/?$/;

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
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
  return typeof xfp === 'string' && xfp.split(',')[0].trim() === 'https';
}

function redirectUriFor(req) {
  const host = req.headers.host;
  if (!host) return null;
  const scheme = isHttps(req) ? 'https' : 'http';
  return `${scheme}://${host}/`;
}

// ─── handlers ──────────────────────────────────────────────────────────────

async function handleList(provider, res) {
  const accounts = await listAccounts(provider);
  return json(res, 200, { accounts });
}

async function handleConnect(provider, req, res) {
  if (!HAS_GOOGLE_OAUTH) {
    return json(res, 503, { error: 'Service Unavailable', detail: 'ATT_OAUTH_CLIENT_SECRET not configured' });
  }
  const redirectUri = redirectUriFor(req);
  if (!redirectUri) return json(res, 400, { error: 'Bad Request', detail: 'missing Host header' });

  const scopes = SCOPES_BY_PROVIDER[provider];
  if (!scopes) return json(res, 404, { error: 'Not Found', detail: `unknown provider: ${provider}` });

  const { verifier, challenge, state } = generatePkce();
  const url = buildConsentUrl({ scopes, redirectUri, state, challenge });
  return json(res, 200, { url, verifier, state });
}

async function handleExchange(provider, req, res) {
  if (!HAS_GOOGLE_OAUTH) {
    return json(res, 503, { error: 'Service Unavailable', detail: 'ATT_OAUTH_CLIENT_SECRET not configured' });
  }
  let body;
  try { body = await readJsonBody(req); }
  catch (err) {
    const status = err.code === 'BODY_TOO_LARGE' ? 413 : 400;
    return json(res, status, { error: 'Bad Request', detail: err.message });
  }
  if (!body || typeof body.code !== 'string' || typeof body.verifier !== 'string') {
    return json(res, 400, { error: 'Bad Request', detail: 'body must be { code, verifier }' });
  }
  const redirectUri = redirectUriFor(req);
  if (!redirectUri) return json(res, 400, { error: 'Bad Request', detail: 'missing Host header' });

  let tokens;
  try {
    tokens = await exchangeAuthCode({ code: body.code, verifier: body.verifier, redirectUri });
  } catch (err) {
    return json(res, 502, { error: 'Bad Gateway', detail: err.message });
  }
  if (!tokens.id_token) {
    return json(res, 502, { error: 'Bad Gateway', detail: 'no id_token in exchange response' });
  }

  let payload;
  try { payload = await verifyIdToken(tokens.id_token); }
  catch (err) {
    return json(res, 401, { error: 'Unauthorized', detail: `id_token verification failed: ${err.message}` });
  }
  if (!payload.email) {
    return json(res, 502, { error: 'Bad Gateway', detail: 'id_token had no email claim' });
  }

  // Note: page-gate email allowlist is NOT enforced here. The page gate
  // controls who can use the dashboard; a linked credential can be any
  // Google account belonging to that user.
  let view;
  try {
    view = await storeCredential(provider, payload.email, tokens);
  } catch (err) {
    if (err.code === 'NO_REFRESH_TOKEN') {
      return json(res, 400, {
        error: 'Bad Request',
        detail: 'no refresh_token returned by Google — re-link with prompt=consent',
      });
    }
    throw err;
  }
  return json(res, 200, { account: view });
}

async function handleDelete(provider, rawAccountId, res) {
  const accountId = decodeURIComponent(rawAccountId);
  const removed = await removeCredential(provider, accountId);
  if (!removed) return json(res, 404, { error: 'Not Found', detail: 'no such account' });
  return json(res, 200, { ok: true });
}

// ─── router entry ──────────────────────────────────────────────────────────

export async function handle(req, res, url) {
  const m = url.pathname.match(ROUTE_RE);
  if (!m) return json(res, 404, { error: 'Not Found' });
  const [, provider, tail] = m;

  // Bare /api/credentials/<provider>
  if (!tail) {
    if (req.method === 'GET' || req.method === 'HEAD') return handleList(provider, res);
    return json(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET' });
  }

  // /connect and /exchange are reserved action names. Anything else is an accountId.
  if (tail === 'connect') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
    return handleConnect(provider, req, res);
  }
  if (tail === 'exchange') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
    return handleExchange(provider, req, res);
  }

  // /api/credentials/<provider>/<accountId>
  if (req.method === 'DELETE') return handleDelete(provider, tail, res);
  return json(res, 405, { error: 'Method Not Allowed' }, { Allow: 'DELETE' });
}
