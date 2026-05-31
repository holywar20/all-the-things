// server/auth-middleware.js — gate /api/* on session cookie
// ───────────────────────────────────────────────────────────────────────────
//   requireSession(req, res)
//     Resolves to the JWT payload on success; req.user is set to
//     { email } as a side effect.
//     On failure, writes a 401/403 JSON response and resolves to false.
//
// Used by server/index.js before dispatching any /api/* route.
// ───────────────────────────────────────────────────────────────────────────

import { verifyIdToken, isAllowed } from './auth-verify.js';
import { parseSessionCookie }        from './auth.js';

function respond(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body, null, 2) + '\n');
}

export async function requireSession(req, res) {
  const jwt = parseSessionCookie(req);
  if (!jwt) {
    respond(res, 401, { error: 'Unauthorized', detail: 'no session' });
    return false;
  }

  let payload;
  try { payload = await verifyIdToken(jwt); }
  catch (err) {
    respond(res, 401, { error: 'Unauthorized', detail: err.message });
    return false;
  }

  if (!isAllowed(payload.email)) {
    respond(res, 403, { error: 'Forbidden', detail: 'email not on allowlist' });
    return false;
  }

  req.user = { email: payload.email };
  return payload;
}
