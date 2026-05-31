// auth/config.js — Google OAuth client configuration
// ───────────────────────────────────────────────────────────────────────────
// CLIENT_ID is public (compiled into the SPA, visible in every browser).
// PKCE flow does not use a client secret, so there is nothing here that
// would be unsafe to ship.
//
// REDIRECT_URI is computed at runtime from location.origin so the same
// build works on localhost and on the eventual production domain. The
// trailing slash matters — Google does exact-string matching against the
// list of authorized redirect URIs registered in Cloud Console.
// ───────────────────────────────────────────────────────────────────────────

export const CLIENT_ID =
  '797023894441-auaeg1o4i4vibh4ur2qllujloqq5foec.apps.googleusercontent.com';

export const SCOPES = 'openid email';

export const REDIRECT_URI = `${location.origin}/`;

export const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
