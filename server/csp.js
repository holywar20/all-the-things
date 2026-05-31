// server/csp.js — Content Security Policy
// ───────────────────────────────────────────────────────────────────────────
// Single source of truth for the CSP directive set. The string returned by
// CSP_VALUE is emitted on every response (Phase 4 of cross_auth-and-api-wiring).
//
// Initial mode is REPORT-ONLY (`Content-Security-Policy-Report-Only` header)
// so violations log to /csp-report without blocking. Flip to enforcing by
// changing `CSP_HEADER_NAME` to `Content-Security-Policy` after an
// observation window with no false positives.
//
// Directive rationale:
//   default-src 'self'                — baseline; everything not specified
//                                       below must come from this origin.
//   script-src 'self' 'unsafe-eval'   — 'unsafe-eval' is required because
//   'sha256-…'                          we ship Vue's full ESM browser build
//                                       (with the template compiler), which
//                                       uses `new Function()` to compile
//                                       template strings at runtime. Without
//                                       it, the app fails to mount. The
//                                       trade-off: an XSS payload could
//                                       eval(), but our templates are baked
//                                       into versioned JS files, not user
//                                       data, so the eval surface is small.
//                                       The alternative is pre-compiled
//                                       templates via a build step — out of
//                                       scope for v1.
//                                       The sha256 entry covers the inline
//                                       `<script type="importmap">` block in
//                                       index.html. Modern Chrome enforces
//                                       script-src on importmaps (older
//                                       rationale that "importmaps are exempt"
//                                       does not hold). The hash is computed
//                                       over the EXACT bytes between the
//                                       opening `>` and closing `<` of the
//                                       script tag, including all leading and
//                                       trailing whitespace. Any whitespace
//                                       change in index.html's importmap
//                                       block invalidates the hash and the
//                                       app fails to load Vue. Recompute via:
//                                         node -e "const fs=require('fs'),c=require('crypto');\
//                                         const m=fs.readFileSync('index.html','utf8')\
//                                         .match(/<script type=\"importmap\">([\\s\\S]*?)<\\/script>/);\
//                                         console.log('sha256-'+c.createHash('sha256')\
//                                         .update(m[1]).digest('base64'))"
//   style-src 'self' 'unsafe-inline'  — covers stylesheets (self-hosted) and
//                                       inline `:style="..."` attributes Vue
//                                       templates rely on.
//   font-src 'self'                   — Geist + Geist Mono are self-hosted
//                                       under /vendor/fonts/.
//   img-src 'self' data:              — `data:` allows tiny inline pixels
//   https://i.ytimg.com                 (placeholder avatars, etc.) without
//   https://www.google.com              opening third-party image hosts.
//   https://*.gstatic.com               i.ytimg.com is the YouTube poster
//                                       thumbnail host; the embedded player
//                                       loads `mqdefault.jpg` etc. from
//                                       there and Chrome attributes the
//                                       fetch to our parent CSP (not the
//                                       iframe's own).
//                                       www.google.com is the Google s2
//                                       favicon source for the links widget
//                                       (`/s2/favicons?domain=…&sz=64`).
//                                       s2 issues a 303 redirect to
//                                       t{0,1,2,3}.gstatic.com (Google's
//                                       favicon CDN); CSP checks each hop
//                                       independently, so the gstatic
//                                       subdomain wildcard is required for
//                                       the redirect target to load. Per-
//                                       tile <img> failures fall through
//                                       to a letter-avatar tier.
//   connect-src 'self'                — Sufficient because OAuth code
//                                       exchange happens server-side; the
//                                       browser never calls Google's token
//                                       endpoint or any other host.
//   frame-src https://www.youtube.com — Media widget embeds YouTube videos.
//                                       accounts.google.com is NOT needed for
//                                       OAuth — OAuth is a top-level
//                                       navigation, not a frame.
//   base-uri 'self'                   — Prevents `<base>` injection
//                                       attacks redirecting relative URLs.
//   form-action 'self'                — Forms can only post to same origin.
//                                       The OAuth redirect is a top-level
//                                       navigation, not a form post, so
//                                       accounts.google.com is not needed.
//   object-src 'none'                 — No `<object>`, `<embed>`, `<applet>`.
//   frame-ancestors 'none'            — This app cannot be iframed (clickjack
//                                       defense). Equivalent to
//                                       X-Frame-Options: DENY.
//   report-uri /csp-report            — Violations POST here (see
//                                       server/index.js routing).
// ───────────────────────────────────────────────────────────────────────────

// Hash of the inline `<script type="importmap">` in index.html. See the
// `script-src` rationale above for how to recompute if the importmap is
// ever edited (any whitespace change invalidates this hash).
const IMPORTMAP_HASH = "'sha256-Iu4yHbmwDN0Gg4xAZyY7heQO2y2Mblls6j+TzevDzlY='";

export const CSP_DIRECTIVES = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-eval' ${IMPORTMAP_HASH}`,
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: https://i.ytimg.com https://www.google.com https://*.gstatic.com",
  "connect-src 'self'",
  "frame-src https://www.youtube.com",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "report-uri /csp-report",
];

export const CSP_VALUE = CSP_DIRECTIVES.join('; ');

// Enforcing as of 2026-05-29 (Phase 4.f). Flipped from Report-Only after
// the post-Phase-6 verification window confirmed zero violations against
// the directive set (importmap hash + i.ytimg.com landed in the same pass).
// To revert to report-only temporarily, change to
// 'Content-Security-Policy-Report-Only' and restart.
export const CSP_HEADER_NAME = 'Content-Security-Policy';

// ─── violation report logging ──────────────────────────────────────────────
// CSP browsers POST violation reports as application/csp-report (Chrome) or
// application/json (Firefox, others). We accept either and append one JSON
// line per report to a flat log file for later review.

import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const REPORT_LOG = resolve(process.env.ATT_CSP_REPORT_LOG || './server/data/csp-violations.log');
const MAX_REPORT_BODY = 50_000;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.setEncoding('utf-8');
    req.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_REPORT_BODY) {
        req.destroy();
        reject(new Error('csp-report body too large'));
      }
    });
    req.on('end',   () => resolve(buf));
    req.on('error', reject);
  });
}

export async function handleCspReport(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' });
    return res.end();
  }

  let raw;
  try { raw = await readBody(req); }
  catch {
    res.writeHead(413);
    return res.end();
  }

  let report;
  try { report = JSON.parse(raw); }
  catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'invalid JSON' }) + '\n');
  }

  const entry = JSON.stringify({
    ts: new Date().toISOString(),
    ua: req.headers['user-agent'] || null,
    report,
  }) + '\n';

  try {
    await mkdir(dirname(REPORT_LOG), { recursive: true });
    await appendFile(REPORT_LOG, entry, 'utf-8');
  } catch (err) {
    console.error('[csp] failed to write report:', err);
  }

  // 204 No Content — browsers don't expect a body here.
  res.writeHead(204);
  res.end();
}

export const CSP_REPORT_PATH = '/csp-report';
