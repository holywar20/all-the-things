// server/calendar.js — Google Calendar proxy
// ───────────────────────────────────────────────────────────────────────────
// Exports a single handle(req, res, url) that routes:
//   GET /api/calendar/calendars?account=<email>
//   GET /api/calendar/events?account=<email>&from=<ISO>&to=<ISO>&calendarIds=<csv>
//
// All outgoing calls to googleapis.com are made here — the browser never
// talks to Google directly (CSP clean; no connect-src change needed).
//
// Route registration (performed by server/index.js):
//   import { handle as calendarHandle } from './calendar.js';
//   // then inside the request router:
//   if (pathname.startsWith('/api/calendar/')) return calendarHandle(req, res, url);
// ───────────────────────────────────────────────────────────────────────────

import { getAccessToken, listAccounts } from './credentials.js';

const GOOGLE_CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';

// ─── helpers ───────────────────────────────────────────────────────────────

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function fetchWithAuth(url, token) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res;
}

// Fetch the calendarList for a given account, returning the stripped shape the
// widget needs. Throws on network or auth error; caller handles.
async function fetchCalendarList(email, token) {
  const res = await fetchWithAuth(
    `${GOOGLE_CALENDAR_BASE}/users/me/calendarList?fields=items(id,summary,backgroundColor,foregroundColor,primary)`,
    token
  );
  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Google calendarList failed: ${res.status}`);
    err.googleStatus = res.status;
    err.googleBody   = body;
    throw err;
  }
  const data = await res.json();
  return (data.items || []).map(item => ({
    id:              item.id,
    summary:         item.summary || '',
    backgroundColor: item.backgroundColor || '#8b5cf6',
    foregroundColor: item.foregroundColor || '#ffffff',
    primary:         !!item.primary,
  }));
}

// ─── route handlers ────────────────────────────────────────────────────────

// GET /api/calendar/calendars?account=<email>
async function handleCalendars(req, res, searchParams) {
  const email = searchParams.get('account');
  if (!email) {
    return json(res, 400, { error: 'account parameter is required' });
  }

  let token;
  try {
    token = await getAccessToken('google', email);
  } catch (err) {
    if (err.code === 'NO_SUCH_ACCOUNT') return json(res, 404, { error: 'account not connected' });
    if (err.code === 'REFRESH_FAILED')  return json(res, 502, { error: 'auth refresh failed', cause: String(err.cause) });
    return json(res, 502, { error: String(err) });
  }

  try {
    const calendars = await fetchCalendarList(email, token);
    return json(res, 200, { calendars });
  } catch (err) {
    if (err.googleStatus) {
      return json(res, 502, { error: `Google API error ${err.googleStatus}`, detail: err.googleBody });
    }
    return json(res, 502, { error: String(err) });
  }
}

// GET /api/calendar/events?account=<email>&from=<ISO>&to=<ISO>&calendarIds=<csv>
async function handleEvents(req, res, searchParams) {
  const email       = searchParams.get('account');
  const from        = searchParams.get('from');
  const to          = searchParams.get('to');
  const rawIds      = searchParams.get('calendarIds');

  if (!email || !from || !to || !rawIds) {
    return json(res, 400, { error: 'account, from, to, and calendarIds parameters are required' });
  }

  // The client encodes each individual calendarId with encodeURIComponent, then
  // joins with comma. Decode each segment individually.
  const calendarIds = rawIds.split(',').map(id => decodeURIComponent(id)).filter(Boolean);

  if (calendarIds.length === 0) {
    return json(res, 200, { events: [], warnings: [] });
  }

  let token;
  try {
    token = await getAccessToken('google', email);
  } catch (err) {
    if (err.code === 'NO_SUCH_ACCOUNT') return json(res, 404, { error: 'account not connected' });
    if (err.code === 'REFRESH_FAILED')  return json(res, 502, { error: 'auth refresh failed', cause: String(err.cause) });
    return json(res, 502, { error: String(err) });
  }

  // Fetch calendarList once per request to resolve colors.
  let calColorMap = {};
  try {
    const cals = await fetchCalendarList(email, token);
    for (const cal of cals) {
      calColorMap[cal.id] = cal.backgroundColor;
    }
  } catch (_) {
    // Color lookup failed — events will have a fallback color; don't abort.
  }

  // Fetch events from each calendar in parallel; per-calendar failures skip+warn.
  const warnings = [];
  const perCalResults = await Promise.all(
    calendarIds.map(async (cid) => {
      const params = new URLSearchParams({
        timeMin:      from,
        timeMax:      to,
        singleEvents: 'true',
        orderBy:      'startTime',
        maxResults:   '50',
      });
      const url = `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(cid)}/events?${params}`;
      try {
        const gRes = await fetchWithAuth(url, token);
        if (!gRes.ok) {
          const body = await gRes.text();
          console.warn(`[calendar] events fetch failed for ${cid}: HTTP ${gRes.status} — ${body}`);
          warnings.push({ calendarId: cid, message: `HTTP ${gRes.status}` });
          return [];
        }
        const data  = await gRes.json();
        const color = calColorMap[cid] || '#8b5cf6';
        return (data.items || []).map(item => {
          const startObj  = item.start  || {};
          const endObj    = item.end    || {};
          const allDay    = !startObj.dateTime;
          const startStr  = allDay ? (startObj.date || '') : startObj.dateTime;
          const endStr    = allDay ? (endObj.date   || '') : endObj.dateTime;
          return {
            id:            item.id || '',
            summary:       item.summary || '(no title)',
            start:         startStr,
            end:           endStr,
            allDay,
            calendarId:    cid,
            calendarColor: color,
          };
        });
      } catch (err) {
        console.warn(`[calendar] events fetch threw for ${cid}:`, err);
        warnings.push({ calendarId: cid, message: String(err) });
        return [];
      }
    })
  );

  // Merge all events and sort by start time (all-day events sort by date string).
  const events = perCalResults.flat().sort((a, b) => {
    if (a.allDay && !b.allDay) return -1;
    if (!a.allDay && b.allDay) return  1;
    return (a.start || '').localeCompare(b.start || '');
  });

  return json(res, 200, { events, warnings });
}

// ─── router ────────────────────────────────────────────────────────────────

export async function handle(req, res, url) {
  // url is a URL object; caller is responsible for constructing it.
  const pathname     = url.pathname;
  const searchParams = url.searchParams;
  const method       = req.method;

  if (method !== 'GET') {
    return json(res, 405, { error: 'method not allowed' });
  }

  if (pathname === '/api/calendar/calendars') {
    return handleCalendars(req, res, searchParams);
  }
  if (pathname === '/api/calendar/events') {
    return handleEvents(req, res, searchParams);
  }

  return json(res, 404, { error: 'not found' });
}
