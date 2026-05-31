// widgets.js — registry barrel
// ───────────────────────────────────────────────────────────────────────────
// Concrete widget components live in ./widgets/*.js. This file is the single
// place that knows the full set: it owns the catalog (drives the picker UI)
// and the type registry (maps the type-string on a saved widget instance to
// the component that renders it).
//
// To add a new widget type:
//   1. create ./widgets/<key>.js exporting <Key>Widget
//   2. import it here
//   3. add an entry to `widgetCatalog` and `widgetTypes` below
//
// Public exports (consumed by app.js):
//   widgetTypes    — { typeString → component }
//   widgetCatalog  — [ { key, label, hint, default } ] for the picker
//   SIZE_CYCLE     — the size cycle order shared by the size badge
// ───────────────────────────────────────────────────────────────────────────

import { SIZE_CYCLE }       from './chrome.js';
import { TodoWidget }       from './todo/index.js';
import { CalendarWidget }   from './calendar/index.js';
import { VoiceWidget }      from './voice/index.js';
import { ScratchpadWidget } from './scratchpad/index.js';
import { MediaWidget }      from './media/index.js';
import { LinksWidget }      from './links/index.js';
import { EmptyWidget }      from './empty.js';

export { SIZE_CYCLE };

// `default` is the seed config for new instances.
export const widgetCatalog = [
  { key: 'todo',       label: 'todo',        hint: 'checklist',            default: { items: [] } },
  { key: 'calendar',   label: 'calendar',    hint: 'google',               default: { activeAccount: null, calendarPrefs: {} } },
  { key: 'scratchpad', label: 'scratchpad',  hint: 'free text',            default: { text: '' } },
  { key: 'media',      label: 'media',       hint: 'youtube embed',        default: { url: '' } },
  { key: 'links',      label: 'links',       hint: 'curated links',        default: { tiles: [] } },
  { key: 'voice',      label: 'voice',       hint: 'text-to-speech · soon', default: {} },
];

// Inject catalog into EmptyWidget so the picker can read it without a prop.
EmptyWidget.catalog = widgetCatalog;

export const widgetTypes = {
  todo:       TodoWidget,
  calendar:   CalendarWidget,
  voice:      VoiceWidget,
  scratchpad: ScratchpadWidget,
  media:      MediaWidget,
  links:      LinksWidget,
  empty:      EmptyWidget,
};
