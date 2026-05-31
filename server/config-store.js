// All The Things — config store
// ───────────────────────────────────────────────────────────────────────────
// Single source of file I/O for the app's persistent state. Backed by one
// JSON file on disk (path from ATT_CONFIG_PATH, default
// ./server/data/config.json). Every mutation goes through a process-level
// async mutex so reads and writes never tear, and writes are atomic
// (write a sibling temp file, then rename).
//
// Slice address protocol:
//   The config file holds:
//     {
//       "layout":  { ...desktops, pinned, current... },
//       "widgets": { [instanceId]: { type: "<type>", content: { ... } } }
//     }
//   Widgets are keyed by instance ID (the uid() value generated client-side
//   at creation), not by type. The type is stored on the slice so handlers
//   can sanity-check incoming PUTs against the existing record.
// ───────────────────────────────────────────────────────────────────────────

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const CONFIG_PATH = resolve(process.env.ATT_CONFIG_PATH || './server/data/config.json');

const DEFAULT_CONFIG = { layout: null, widgets: {} };

// ─── write lock ────────────────────────────────────────────────────────────
let chain = Promise.resolve();
function withLock(fn) {
  // Run regardless of prior failure; keep the chain alive on errors.
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

// ─── file I/O ──────────────────────────────────────────────────────────────
async function readConfig() {
  try {
    const raw = await readFile(CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      layout:  parsed.layout ?? null,
      widgets: parsed.widgets && typeof parsed.widgets === 'object' ? parsed.widgets : {},
    };
  } catch (err) {
    if (err.code === 'ENOENT') return structuredClone(DEFAULT_CONFIG);
    throw err;
  }
}

async function writeConfig(config) {
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  const tmp = `${CONFIG_PATH}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  await rename(tmp, CONFIG_PATH);
}

// ─── public API ────────────────────────────────────────────────────────────
export function getLayout() {
  return withLock(async () => {
    const cfg = await readConfig();
    return cfg.layout;
  });
}

export function putLayout(layout) {
  return withLock(async () => {
    const cfg = await readConfig();
    cfg.layout = layout;
    await writeConfig(cfg);
    return cfg.layout;
  });
}

export function getSlice(id) {
  return withLock(async () => {
    const cfg = await readConfig();
    return cfg.widgets[id] ?? null;     // { type, content } | null
  });
}

export function putSlice(id, type, content) {
  return withLock(async () => {
    const cfg = await readConfig();
    const existing = cfg.widgets[id];
    if (existing && existing.type !== type) {
      const err = new Error(`type mismatch for widget id "${id}": existing="${existing.type}", incoming="${type}"`);
      err.code = 'TYPE_MISMATCH';
      throw err;
    }
    cfg.widgets[id] = { type, content };
    await writeConfig(cfg);
    return cfg.widgets[id];
  });
}
