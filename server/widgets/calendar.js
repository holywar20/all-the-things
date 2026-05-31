// server/widgets/calendar.js — GET/PUT handler for the calendar widget config
// ───────────────────────────────────────────────────────────────────────────
// Persists the WidgetConfig shape:
//   { activeAccount: string|null, calendarPrefs: { [email]: { [calId]: { visible: bool } } } }
//
// Route wiring (performed by server/index.js after both agent sessions merge):
//   GET  /api/widgets/calendar/:id  → get(id)
//   PUT  /api/widgets/calendar/:id  → put(id, body)
// ───────────────────────────────────────────────────────────────────────────
import * as store from '../config-store.js';

const TYPE = 'calendar';

export async function get(id) {
  const slice = await store.getSlice(id);
  return slice?.content ?? null;
}

export async function put(id, content) {
  const slice = await store.putSlice(id, TYPE, content);
  return slice.content;
}
