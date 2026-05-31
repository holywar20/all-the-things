// server/widgets — registry of per-widget handlers.
//
// Each handler exports { get(id), put(id, content) } and delegates to
// the config-store slice helpers. The routing layer in server/index.js
// dispatches by widget type using this map.

import * as todo       from './todo.js';
import * as scratchpad from './scratchpad.js';
import * as media      from './media.js';
import * as calendar   from './calendar.js';
import * as voice      from './voice.js';
import * as links      from './links.js';

export const widgetHandlers = {
  todo,
  scratchpad,
  media,
  calendar,
  voice,
  links,
};
