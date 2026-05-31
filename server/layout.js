// server/layout — layout GET/PUT handler
// ───────────────────────────────────────────────────────────────────────────
//   GET  /api/layout   → returns the current layout (null if unset)
//   PUT  /api/layout   → replaces the layout with the request body (JSON);
//                        returns the stored value so the client can verify
//
// Pass-through: any JSON value is accepted; shape validation is the
// client's responsibility. Atomic write via config-store's mutex.
// ───────────────────────────────────────────────────────────────────────────

import * as store from './config-store.js';

const MAX_BODY = 1_000_000; // 1 MB ceiling; layout is small.

function respond(res, status, body, headers = {}) {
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

export async function handle(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const layout = await store.getLayout();
    return respond(res, 200, layout);
  }

  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req); }
    catch (err) {
      const status = err.code === 'BODY_TOO_LARGE' ? 413 : 400;
      return respond(res, status, { error: 'Bad Request', detail: err.message });
    }
    if (body === undefined) {
      return respond(res, 400, { error: 'Bad Request', detail: 'Body required (JSON value)' });
    }
    const layout = await store.putLayout(body);
    return respond(res, 200, layout);
  }

  return respond(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET, HEAD, PUT' });
}
