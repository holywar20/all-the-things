// auth/oauth.js — Google OAuth 2.0 with PKCE (client side)
// ───────────────────────────────────────────────────────────────────────────
// Three public entry points:
//
//   startLogin()
//     Identity flow. Generates a fresh PKCE verifier + state, stashes both
//     in sessionStorage, and navigates to Google's consent screen with the
//     login scopes.
//
//   startCredentialLink(provider)
//     Credential-link flow. Asks the server to mint a consent URL for an
//     incremental scope grant (e.g. calendar.readonly). Stashes the
//     server-returned verifier + state in sessionStorage and navigates to
//     Google. The user's identity does NOT change.
//
//   finishCallbackIfPresent()
//     Inspects `?code=…&state=…` on the current URL. Figures out from
//     sessionStorage which flow is in play:
//       - login state    → POST /auth/session (sets cookie, returns identity)
//       - credlink state → POST /api/credentials/<provider>/exchange (stores
//                          tokens server-side, returns null since identity
//                          is unchanged)
//     Returns identity on login, null on no-callback or credlink success,
//     throws on state mismatch / exchange failure.
//
// The browser never makes a cross-origin call to Google's token endpoint.
// CSP `connect-src 'self'` is sufficient.
// ───────────────────────────────────────────────────────────────────────────

import { CLIENT_ID, SCOPES, REDIRECT_URI, AUTH_ENDPOINT } from './config.js';

// Login flow stash
const VERIFIER_KEY = '__att_pkce_verifier';
const STATE_KEY    = '__att_pkce_state';

// Credential-link flow stash
const CL_VERIFIER_KEY = '__att_credlink_verifier';
const CL_STATE_KEY    = '__att_credlink_state';
const CL_PROVIDER_KEY = '__att_credlink_provider';

// ─── base64url + sha256 helpers ────────────────────────────────────────────
function base64UrlEncode(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBase64Url(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function sha256Base64Url(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(hash);
}

// ─── login flow ────────────────────────────────────────────────────────────
export async function startLogin() {
  const verifier  = randomBase64Url(64);
  const challenge = await sha256Base64Url(verifier);
  const state     = randomBase64Url(16);

  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);

  const params = new URLSearchParams({
    response_type:         'code',
    client_id:             CLIENT_ID,
    redirect_uri:          REDIRECT_URI,
    scope:                 SCOPES,
    code_challenge:        challenge,
    code_challenge_method: 'S256',
    state,
    prompt:                'select_account',
  });

  location.assign(`${AUTH_ENDPOINT}?${params.toString()}`);
}

// ─── credential-link flow ──────────────────────────────────────────────────
//
// The server mints the consent URL because it owns the per-provider scope set
// and the client secret. The verifier + state come back from the server, get
// stashed in sessionStorage, and the browser navigates. On return,
// finishCallbackIfPresent picks up the state and POSTs the code +verifier to
// the exchange endpoint.
export async function startCredentialLink(provider) {
  const res = await fetch(`/api/credentials/${encodeURIComponent(provider)}/connect`, {
    method:      'POST',
    headers:     { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body:        JSON.stringify({}),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`/api/credentials/${provider}/connect failed: HTTP ${res.status} ${body}`);
  }
  const { url, verifier, state } = await res.json();
  if (!url || !verifier || !state) {
    throw new Error('credential-link connect response missing url/verifier/state');
  }

  sessionStorage.setItem(CL_VERIFIER_KEY, verifier);
  sessionStorage.setItem(CL_STATE_KEY,    state);
  sessionStorage.setItem(CL_PROVIDER_KEY, provider);

  location.assign(url);
}

// ─── callback dispatch ─────────────────────────────────────────────────────
export async function finishCallbackIfPresent() {
  const url   = new URL(location.href);
  const code  = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  if (error) {
    clearLoginStash();
    clearCredLinkStash();
    cleanCallbackUrl();
    throw new Error(`oauth error: ${error}`);
  }
  if (!code) return null;   // normal page load — no callback in URL

  // Credential-link flow takes priority if its state matches. The user can
  // only have one outstanding OAuth flow at a time, so a state match is
  // unambiguous.
  const expectedCredLinkState = sessionStorage.getItem(CL_STATE_KEY);
  if (expectedCredLinkState && state === expectedCredLinkState) {
    return finishCredentialLink(code);
  }

  // Otherwise it's the login flow.
  const expectedLoginState = sessionStorage.getItem(STATE_KEY);
  const loginVerifier      = sessionStorage.getItem(VERIFIER_KEY);
  clearLoginStash();
  cleanCallbackUrl();

  if (!loginVerifier || !expectedLoginState || state !== expectedLoginState) {
    throw new Error('oauth state mismatch — possible csrf, rejecting');
  }

  const res = await fetch('/auth/session', {
    method:      'POST',
    headers:     { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body:        JSON.stringify({ code, verifier: loginVerifier }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`/auth/session failed: HTTP ${res.status} ${body}`);
  }
  const data = await res.json();
  return data.identity || null;
}

async function finishCredentialLink(code) {
  const verifier = sessionStorage.getItem(CL_VERIFIER_KEY);
  const provider = sessionStorage.getItem(CL_PROVIDER_KEY);
  clearCredLinkStash();
  cleanCallbackUrl();

  if (!verifier || !provider) {
    throw new Error('credential-link state present but verifier/provider missing — rejecting');
  }

  const res = await fetch(`/api/credentials/${encodeURIComponent(provider)}/exchange`, {
    method:      'POST',
    headers:     { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body:        JSON.stringify({ code, verifier }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`/api/credentials/${provider}/exchange failed: HTTP ${res.status} ${body}`);
  }
  // Credential stored server-side; identity is unchanged. Return null so
  // bootAuth falls through to its /auth/me probe and restores identity from
  // the existing cookie.
  return null;
}

// ─── tidy ──────────────────────────────────────────────────────────────────
function clearLoginStash() {
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
}
function clearCredLinkStash() {
  sessionStorage.removeItem(CL_VERIFIER_KEY);
  sessionStorage.removeItem(CL_STATE_KEY);
  sessionStorage.removeItem(CL_PROVIDER_KEY);
}

function cleanCallbackUrl() {
  const url = new URL(location.href);
  for (const k of ['code', 'state', 'scope', 'authuser', 'prompt', 'error']) {
    url.searchParams.delete(k);
  }
  history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
}
