// auth/state.js — reactive identity + fetch interception
// ───────────────────────────────────────────────────────────────────────────
// Module-level reactive state shared across the app:
//
//   identity   — { email } | null. Components read this directly; it is
//                set by bootAuth() and cleared by logout() (or by a 401
//                bounce on an /api/* call).
//   authError  — last user-facing OAuth flow error (string | null).
//   apiError   — last non-401 /api error, surfaced as the failure banner.
//
// Boot flow (called once by app.js before mount):
//   1. If the URL has ?code=… → POST to /auth/session, set identity.
//   2. Else GET /auth/me — if 200, restore identity from cookie.
//   3. Else identity stays null and the AuthWall renders.
//
// Fetch interception:
//   window.fetch is wrapped once at module load. A 401 on any /api/*
//   call clears identity and redirects through OAuth. /auth/* 401s are
//   passed through so the OAuth flow can handle them directly. Non-401
//   /api/* failures populate apiError so the failure banner can render.
// ───────────────────────────────────────────────────────────────────────────

import { ref } from 'vue';
import { startLogin, finishCallbackIfPresent } from './oauth.js';

export const identity  = ref(null);   // { email } | null
export const authError = ref(null);
export const apiError  = ref(null);   // { url, status, ts } | null

// Capture the native fetch BEFORE we monkey-patch, so internal calls
// (login probe, logout) don't re-enter the wrapper.
const origFetch = window.fetch.bind(window);

// ─── boot ──────────────────────────────────────────────────────────────────
export async function bootAuth() {
  // 1. OAuth callback in the URL?
  try {
    const fromCallback = await finishCallbackIfPresent();
    if (fromCallback) {
      identity.value = fromCallback;
      return;
    }
  } catch (err) {
    console.warn('[auth] callback failed:', err);
    authError.value = err.message || String(err);
    return;
  }

  // 2. Cookie session already live?
  try {
    const res = await origFetch('/auth/me', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      identity.value = data.identity || null;
    }
    // 401/403 → identity stays null; the AuthWall renders.
  } catch (err) {
    console.warn('[auth] /auth/me probe failed:', err);
  }
}

export function login() {
  authError.value = null;
  startLogin();
}

export async function logout() {
  try {
    await origFetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch (err) {
    console.warn('[auth] /auth/logout failed:', err);
  }
  identity.value = null;
  apiError.value = null;
}

// ─── 401-intercepting fetch wrapper ────────────────────────────────────────
// Installed once at module load. Same-origin app, single API surface — the
// global interception is contained and avoids threading authedFetch through
// every composable.
window.fetch = async function patchedFetch(input, init) {
  const res = await origFetch(input, init);

  const url = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.pathname + (input.search || '')
      : (input && input.url) || '';

  const isApi = url.startsWith('/api/');

  if (res.status === 401 && isApi) {
    // If the user is already on the AuthWall (no identity), don't loop —
    // the 401 is expected. Just let it propagate so the caller can handle.
    if (!identity.value) return res;

    identity.value  = null;
    authError.value = 'session expired — re-authenticating…';
    startLogin();
    // Never resolve — the page is navigating away. Return a never-resolving
    // promise so callers don't try to process the 401 body.
    return new Promise(() => {});
  }

  if (isApi) {
    if (!res.ok) {
      apiError.value = { url, status: res.status, ts: Date.now() };
    } else if (apiError.value) {
      apiError.value = null;
    }
  }

  return res;
};
