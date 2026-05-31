// server/google-oauth.js — Google OAuth helpers for the credentials service
// ───────────────────────────────────────────────────────────────────────────
// PKCE + client-secret flow against https://oauth2.googleapis.com/token.
// Identity-only login lives in server/auth.js. This module is for the
// offline, refresh-token-issuing flow that backs server/credentials.js.
//
// Three public functions:
//   generatePkce()        → { verifier, challenge, state }
//   buildConsentUrl(opts) → Google consent URL with offline access + the
//                           supplied scopes
//   exchangeAuthCode(opts) → POST authorization_code, returns Google's full
//                            token response (access + refresh + id_token)
//   refreshAccessToken(refreshToken) → POST refresh_token, returns refreshed
//                                      access_token (no new refresh_token
//                                      unless Google rotated)
//
// All four reuse the same CLIENT_ID + CLIENT_SECRET env vars as server/auth.js.
// ───────────────────────────────────────────────────────────────────────────

import { createHash, randomBytes } from 'node:crypto';

const CONSENT_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT   = 'https://oauth2.googleapis.com/token';

const CLIENT_ID = process.env.ATT_OAUTH_CLIENT_ID
  || '797023894441-auaeg1o4i4vibh4ur2qllujloqq5foec.apps.googleusercontent.com';
const CLIENT_SECRET = process.env.ATT_OAUTH_CLIENT_SECRET || null;
export const HAS_GOOGLE_OAUTH = Boolean(CLIENT_SECRET);

// Flat per-provider scope set. Every account linked to a provider gets the
// same scopes — so getAccessToken('google', anyone) returns a token usable by
// every google-backed widget. Add scopes here when a new widget needs them.
// `openid` + `email` are mandatory: we use the returned id_token to learn
// which Google account just consented (the account key in storage).
export const SCOPES_BY_PROVIDER = {
  google: [
    'openid',
    'email',
    'https://www.googleapis.com/auth/calendar.readonly',
  ],
};

function base64Url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generatePkce() {
  const verifier  = base64Url(randomBytes(64));
  const challenge = base64Url(createHash('sha256').update(verifier).digest());
  const state     = base64Url(randomBytes(16));
  return { verifier, challenge, state };
}

export function buildConsentUrl({ scopes, redirectUri, state, challenge }) {
  const params = new URLSearchParams({
    response_type:          'code',
    client_id:              CLIENT_ID,
    redirect_uri:           redirectUri,
    scope:                  scopes.join(' '),
    code_challenge:         challenge,
    code_challenge_method:  'S256',
    state,
    // offline → returns a refresh_token. consent → forces the consent page
    // even if the user previously authorized us (necessary to get a new
    // refresh_token; Google only issues one on explicit consent).
    access_type:            'offline',
    prompt:                 'consent select_account',
    include_granted_scopes: 'true',
  });
  return `${CONSENT_ENDPOINT}?${params.toString()}`;
}

async function postForm(body) {
  const res = await fetch(TOKEN_ENDPOINT, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error(`token endpoint non-JSON: ${text.slice(0, 200)}`); }
  return { ok: res.ok, status: res.status, data };
}

export async function exchangeAuthCode({ code, verifier, redirectUri }) {
  if (!CLIENT_SECRET) throw new Error('ATT_OAUTH_CLIENT_SECRET not configured');
  const body = new URLSearchParams({
    grant_type:    'authorization_code',
    code,
    client_id:     CLIENT_ID,
    client_secret: CLIENT_SECRET,
    redirect_uri:  redirectUri,
    code_verifier: verifier,
  });
  const { ok, status, data } = await postForm(body);
  if (!ok) throw new Error(`token endpoint failed: HTTP ${status} ${JSON.stringify(data)}`);
  return data;  // { access_token, refresh_token, expires_in, id_token, scope, token_type }
}

export async function refreshAccessToken(refreshToken) {
  if (!CLIENT_SECRET) throw new Error('ATT_OAUTH_CLIENT_SECRET not configured');
  const body = new URLSearchParams({
    grant_type:    'refresh_token',
    refresh_token: refreshToken,
    client_id:     CLIENT_ID,
    client_secret: CLIENT_SECRET,
  });
  const { ok, status, data } = await postForm(body);
  if (!ok) {
    const err = new Error(`refresh failed: HTTP ${status} ${JSON.stringify(data)}`);
    err.code         = data.error || 'REFRESH_FAILED';
    err.googleStatus = status;
    throw err;
  }
  return data;  // { access_token, expires_in, scope, token_type } (no refresh_token unless rotated)
}
