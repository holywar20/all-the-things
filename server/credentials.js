// server/credentials.js — per-provider account credential store
// ───────────────────────────────────────────────────────────────────────────
// Stores access + refresh tokens for linked third-party accounts under
//   server/data/credentials/<provider>/<accountId>.json
//
// Widgets do NOT touch tokens. Inside a server-side handler, call
//   const token = await getAccessToken('google', email);
// which returns a fresh access token, transparently refreshing if within
// REFRESH_WINDOW_SEC of expiry.
//
// Tokens never leave the server. Browser-facing endpoints expose only the
// public view (email, scopes, connectedAt) via listAccounts().
//
// Persistence is plain JSON. No at-rest encryption — defended by filesystem
// ACL + the page allowlist. The threat model accepts that host compromise
// means linked-account compromise; the credentials store doesn't expand
// that surface meaningfully.
// ───────────────────────────────────────────────────────────────────────────

import { readFile, writeFile, rename, mkdir, readdir, unlink } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { refreshAccessToken } from './google-oauth.js';

const REFRESH_WINDOW_SEC = 60;
const BASE_DIR = resolve(process.env.ATT_CREDENTIALS_DIR || './server/data/credentials');
const PROVIDERS = new Set(['google']);

function assertProvider(provider) {
  if (!PROVIDERS.has(provider)) {
    const err = new Error(`unknown provider: ${provider}`);
    err.code = 'UNKNOWN_PROVIDER';
    throw err;
  }
}

function pathFor(provider, accountId) {
  assertProvider(provider);
  const key = encodeURIComponent(String(accountId).toLowerCase());
  return join(BASE_DIR, provider, `${key}.json`);
}

async function readRecord(provider, accountId) {
  try {
    const raw = await readFile(pathFor(provider, accountId), 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function writeRecord(provider, accountId, record) {
  const fp = pathFor(provider, accountId);
  await mkdir(dirname(fp), { recursive: true });
  const tmp = `${fp}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, JSON.stringify(record, null, 2) + '\n', 'utf-8');
  await rename(tmp, fp);
}

function publicView(record) {
  return {
    email:       record.email,
    scopes:      record.scopes,
    connectedAt: record.connectedAt,
  };
}

// ─── public api ────────────────────────────────────────────────────────────

// Save a credential after a fresh auth-code exchange. The caller must have
// verified the id_token already and extracted the email.
export async function storeCredential(provider, email, tokenResponse) {
  assertProvider(provider);
  if (!tokenResponse.refresh_token) {
    // Google only issues a refresh_token on explicit consent. Without one
    // we can't keep the account live — reject so the UI prompts a re-link.
    const err = new Error('no refresh_token in token response — incremental consent did not return offline access');
    err.code = 'NO_REFRESH_TOKEN';
    throw err;
  }
  const now = Math.floor(Date.now() / 1000);
  const record = {
    provider,
    email:        String(email).toLowerCase(),
    accessToken:  tokenResponse.access_token,
    refreshToken: tokenResponse.refresh_token,
    expiresAt:    now + (tokenResponse.expires_in || 3600),
    scopes:       (tokenResponse.scope || '').split(' ').filter(Boolean),
    connectedAt:  new Date().toISOString(),
  };
  await writeRecord(provider, record.email, record);
  return publicView(record);
}

export async function removeCredential(provider, accountId) {
  try {
    await unlink(pathFor(provider, accountId));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

export async function listAccounts(provider) {
  assertProvider(provider);
  const dir = join(BASE_DIR, provider);
  let entries;
  try { entries = await readdir(dir); }
  catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = await readFile(join(dir, name), 'utf-8');
      out.push(publicView(JSON.parse(raw)));
    } catch {
      // Skip unreadable / malformed files rather than failing the whole list.
    }
  }
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

// Returns a fresh access token for (provider, accountId). Refreshes if
// within REFRESH_WINDOW_SEC of expiry and persists the new token.
//   { code: 'NO_SUCH_ACCOUNT' }   account is not linked
//   { code: 'REFRESH_FAILED' }    refresh token rejected by Google
//                                 (revoked, rotated, invalid_grant, etc.)
export async function getAccessToken(provider, accountId) {
  const record = await readRecord(provider, accountId);
  if (!record) {
    const err = new Error(`no credential for ${provider}/${accountId}`);
    err.code = 'NO_SUCH_ACCOUNT';
    throw err;
  }
  const now = Math.floor(Date.now() / 1000);
  if (record.expiresAt - now > REFRESH_WINDOW_SEC) {
    return record.accessToken;
  }

  let resp;
  try {
    resp = await refreshAccessToken(record.refreshToken);
  } catch (cause) {
    const err = new Error(`refresh failed for ${provider}/${accountId}: ${cause.message}`);
    err.code  = 'REFRESH_FAILED';
    err.cause = cause;
    throw err;
  }

  record.accessToken = resp.access_token;
  record.expiresAt   = now + (resp.expires_in || 3600);
  if (resp.refresh_token) record.refreshToken = resp.refresh_token;
  if (resp.scope)         record.scopes       = resp.scope.split(' ').filter(Boolean);
  await writeRecord(provider, record.email, record);
  return record.accessToken;
}
