// server/auth-verify.js — Google ID-token verification + email allowlist
// ───────────────────────────────────────────────────────────────────────────
// Verifies a Google-issued OpenID Connect ID token (JWS, alg=RS256).
// Fetches Google's JWKS lazily and caches it; refreshes on TTL expiry or
// on a kid miss (key rotation).
//
// Zero npm dependencies — uses node:crypto's built-in JWK support.
//
// Exports:
//   verifyIdToken(jwt)  → payload (object) on success
//                         throws on bad signature, bad claims, or expiry
//   isAllowed(email)    → boolean against ATT_ALLOWED_EMAILS env var
//   ALLOWED_EMAILS      → snapshot of the parsed allowlist (for logging)
//
// Env:
//   ATT_OAUTH_CLIENT_ID  Google OAuth client ID (defaults to the dev one
//                        baked into auth/config.js — same value, kept in
//                        sync manually)
//   ATT_ALLOWED_EMAILS   comma-separated; empty/unset = fail closed
// ───────────────────────────────────────────────────────────────────────────

import { createPublicKey, createVerify } from 'node:crypto';

const JWKS_URI    = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS     = new Set(['https://accounts.google.com', 'accounts.google.com']);
const JWKS_TTL_MS = 60 * 60 * 1000;   // 1 hour

const AUDIENCE = process.env.ATT_OAUTH_CLIENT_ID
  || '797023894441-auaeg1o4i4vibh4ur2qllujloqq5foec.apps.googleusercontent.com';

export const ALLOWED_EMAILS = (() => {
  const raw = process.env.ATT_ALLOWED_EMAILS || '';
  return new Set(
    raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  );
})();

export function isAllowed(email) {
  if (!email) return false;
  if (ALLOWED_EMAILS.size === 0) return false;   // fail-closed
  return ALLOWED_EMAILS.has(String(email).toLowerCase());
}

// ─── JWKS cache ────────────────────────────────────────────────────────────
let jwksCache = null;     // { keys: [...], fetchedAt }
let inFlight  = null;

async function fetchJwks() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const res = await fetch(JWKS_URI);
    if (!res.ok) throw new Error(`JWKS fetch failed: HTTP ${res.status}`);
    const body = await res.json();
    jwksCache = { keys: body.keys || [], fetchedAt: Date.now() };
    return jwksCache;
  })();
  try { return await inFlight; } finally { inFlight = null; }
}

async function getKey(kid) {
  if (!jwksCache || Date.now() - jwksCache.fetchedAt > JWKS_TTL_MS) {
    await fetchJwks();
  }
  let match = jwksCache.keys.find((k) => k.kid === kid);
  if (!match) {
    // Cache may be stale due to rotation — force one refresh.
    jwksCache = null;
    await fetchJwks();
    match = jwksCache.keys.find((k) => k.kid === kid);
  }
  if (!match) throw new Error(`unknown JWKS kid: ${kid}`);
  return createPublicKey({ key: match, format: 'jwk' });
}

// ─── base64url helpers ─────────────────────────────────────────────────────
function b64urlToBuf(s) {
  let str = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64');
}
function b64urlToJson(s) {
  return JSON.parse(b64urlToBuf(s).toString('utf-8'));
}

// ─── verify ────────────────────────────────────────────────────────────────
export async function verifyIdToken(jwt) {
  if (typeof jwt !== 'string') throw new Error('jwt must be a string');
  const parts = jwt.split('.');
  if (parts.length !== 3) throw new Error('malformed jwt');

  const [h64, p64, s64] = parts;
  const header  = b64urlToJson(h64);
  const payload = b64urlToJson(p64);
  const signature = b64urlToBuf(s64);

  if (header.alg !== 'RS256') throw new Error(`unsupported alg: ${header.alg}`);
  if (!header.kid)            throw new Error('jwt missing kid');

  const key = await getKey(header.kid);
  const v   = createVerify('RSA-SHA256');
  v.update(`${h64}.${p64}`);
  v.end();
  if (!v.verify(key, signature)) throw new Error('signature verification failed');

  if (!ISSUERS.has(payload.iss))  throw new Error(`bad iss: ${payload.iss}`);
  if (payload.aud !== AUDIENCE)   throw new Error(`bad aud: ${payload.aud}`);

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < now) {
    throw new Error('jwt expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > now + 300) {
    throw new Error('jwt iat in future');
  }

  return payload;
}
