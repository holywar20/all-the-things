// All The Things — local API + static server
// ───────────────────────────────────────────────────────────────────────────
// This entry point:
//   - boots an HTTP listener on PORT (default 3001),
//   - serves static files from the project root (with _Claude/, server/,
//     .git/, and node_modules/ blocked),
//   - routes /api/layout to the layout handler (Phase 2.a — implemented),
//   - routes /api/widgets/:type/:id to per-widget handlers (Phase 1 —
//     not yet registered; returns 501 with a phase-pointing body).
//
// Run:  node server/index.js
// Env:  PORT              default 3001
//       ATT_CONFIG_PATH   default ./server/data/config.json
// ───────────────────────────────────────────────────────────────────────────

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as store         from './config-store.js';
import * as layoutHandler from './layout.js';
import * as authHandler   from './auth.js';
import * as credRoutes    from './credentials-routes.js';
import * as calendarApi   from './calendar.js';
import { widgetHandlers } from './widgets/index.js';
import { requireSession } from './auth-middleware.js';
import { ALLOWED_EMAILS } from './auth-verify.js';
import { HAS_CLIENT_SECRET } from './auth.js';
import { CSP_VALUE, CSP_HEADER_NAME, CSP_REPORT_PATH, handleCspReport } from './csp.js';

const PORT = Number(process.env.PORT || 3001);
const SERVER_DIR = resolve(fileURLToPath(import.meta.url), '..');
const PROJECT_ROOT = resolve(SERVER_DIR, '..');

// Top-level paths never served as static content.
const BLOCKED_PREFIXES = ['_Claude', 'server', '.git', 'node_modules'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.webp': 'image/webp',
  '.ico':  'image/x-icon',
  '.woff':  'font/woff',
  '.woff2': 'font/woff2',
};

function jsonResponse(res, status, body, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(body, null, 2) + '\n');
}

const MAX_WIDGET_BODY = 1_000_000;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.setEncoding('utf-8');
    req.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_WIDGET_BODY) {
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

// ─── static serving ────────────────────────────────────────────────────────
function isBlockedPath(rel) {
  const first = rel.split(/[\\/]/)[0];
  return BLOCKED_PREFIXES.includes(first);
}

async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  if (rel.includes('..'))   return jsonResponse(res, 404, { error: 'Not Found' });
  if (isBlockedPath(rel))   return jsonResponse(res, 404, { error: 'Not Found' });

  const filePath = join(PROJECT_ROOT, rel);
  if (!filePath.startsWith(PROJECT_ROOT + sep) && filePath !== PROJECT_ROOT) {
    return jsonResponse(res, 404, { error: 'Not Found' });
  }

  try {
    const s = await stat(filePath);
    if (s.isDirectory()) return jsonResponse(res, 404, { error: 'Not Found' });
    const buf = await readFile(filePath);
    const mime = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(buf);
  } catch (err) {
    return jsonResponse(res, 404, { error: 'Not Found' });
  }
}

// ─── routing ───────────────────────────────────────────────────────────────
const WIDGET_RE      = /^\/api\/widgets\/([^/]+)\/([^/]+)\/?$/;
const LAYOUT_RE      = /^\/api\/layout\/?$/;
const CREDENTIALS_RE = /^\/api\/credentials\//;
const CALENDAR_RE    = /^\/api\/calendar\//;
// Exact set of paths handled by the auth API. Static files under /auth/
// (auth/state.js, auth/wall.js, auth/oauth.js, auth/config.js) MUST fall
// through to the static handler — they live in the same top-level folder
// the SPA imports from. Using a prefix match here would shadow them.
const AUTH_ROUTES = new Set(['/auth/session', '/auth/logout', '/auth/me']);

async function handleRequest(req, res) {
  const url  = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;

  // CSP header on every response. Set before any dispatch so subsequent
  // writeHead calls preserve it (Node merges setHeader with writeHead headers).
  res.setHeader(CSP_HEADER_NAME, CSP_VALUE);

  // /csp-report → violation log endpoint (no session required, browsers
  // send these without credentials).
  if (path === CSP_REPORT_PATH) {
    return handleCspReport(req, res);
  }

  // /auth/{session,logout,me} → auth endpoints (no session required —
  // they create/destroy it). Other paths under /auth/ are client modules
  // and fall through to the static handler below.
  if (AUTH_ROUTES.has(path)) {
    return authHandler.handle(req, res, path);
  }

  // /api/* → require a valid, allowlisted session cookie
  if (path.startsWith('/api/')) {
    const ok = await requireSession(req, res);
    if (!ok) return;     // 401/403 already written

    // /api/layout → layout handler
    if (LAYOUT_RE.test(path)) {
      return layoutHandler.handle(req, res);
    }

    // /api/credentials/* → credentials service routes
    if (CREDENTIALS_RE.test(path)) {
      return credRoutes.handle(req, res, url);
    }

    // /api/calendar/* → Google Calendar proxy (uses credentials service)
    if (CALENDAR_RE.test(path)) {
      return calendarApi.handle(req, res, url);
    }

    // /api/widgets/:type/:id → per-widget handlers
    const m = path.match(WIDGET_RE);
    if (m) {
      const [, type, id] = m;
      const handler = widgetHandlers[type];
      if (!handler) return jsonResponse(res, 404, { error: 'Not Found', detail: `Unknown widget type: "${type}"` });

      if (req.method === 'GET' || req.method === 'HEAD') {
        const content = await handler.get(id);
        return jsonResponse(res, 200, { content });
      }
      if (req.method === 'PUT') {
        let body;
        try { body = await readJsonBody(req); }
        catch (err) {
          const status = err.code === 'BODY_TOO_LARGE' ? 413 : 400;
          return jsonResponse(res, status, { error: 'Bad Request', detail: err.message });
        }
        if (body === undefined) {
          return jsonResponse(res, 400, { error: 'Bad Request', detail: 'Body required (JSON value)' });
        }
        try {
          const content = await handler.put(id, body);
          return jsonResponse(res, 200, { content });
        } catch (err) {
          if (err.code === 'TYPE_MISMATCH') return jsonResponse(res, 409, { error: 'Conflict', detail: err.message });
          if (err.code === 'INVALID_SHAPE')  return jsonResponse(res, 400, { error: 'Bad Request', detail: err.message });
          throw err;
        }
      }
      return jsonResponse(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET, HEAD, PUT' });
    }

    // Any other /api path: 404 to catch typos cleanly.
    return jsonResponse(res, 404, { error: 'Not Found', detail: `Unknown API route: ${req.method} ${path}` });
  }

  // Everything else: static files (GET / HEAD only).
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return jsonResponse(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET, HEAD' });
  }
  return serveStatic(req, res, path);
}

const server = createServer(async (req, res) => {
  const startedAt = Date.now();
  try {
    await handleRequest(req, res);
  } catch (err) {
    console.error('handler error:', err);
    if (!res.headersSent) jsonResponse(res, 500, { error: 'Internal Server Error' });
    else res.end();
  }
  const ms = Date.now() - startedAt;
  console.log(`${req.method} ${req.url} → ${res.statusCode} (${ms}ms)`);
});

server.listen(PORT, () => {
  console.log(`all-the-things server  http://localhost:${PORT}`);
  console.log(`  project root         ${PROJECT_ROOT}`);
  console.log(`  config file          ${store.CONFIG_PATH}`);
  console.log(`  allowed emails       ${ALLOWED_EMAILS.size === 0 ? '(none — fail-closed)' : Array.from(ALLOWED_EMAILS).join(', ')}`);
  console.log(`  client secret        ${HAS_CLIENT_SECRET ? 'configured' : '(not set — /auth/session will return 503)'}`);
  console.log(`  CSP                  ${CSP_HEADER_NAME === 'Content-Security-Policy' ? 'ENFORCING' : 'report-only'}`);
  console.log(`  POST    /auth/session          → server-side code exchange`);
  console.log(`  POST    /auth/logout           → clear session`);
  console.log(`  GET     /auth/me               → identity from cookie`);
  console.log(`  POST    /csp-report            → violation logging`);
  console.log(`  GET/PUT /api/layout            → gated by session`);
  console.log(`  GET/PUT /api/widgets/:t/:id    → gated by session (${Object.keys(widgetHandlers).join(', ')})`);
  console.log(`  /api/credentials/*             → gated by session`);
  console.log(`  GET     /api/calendar/*        → gated by session`);
});
