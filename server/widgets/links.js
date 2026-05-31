// server/widgets/links.js — GET/PUT handler for the links widget
import * as store from '../config-store.js';

const TYPE = 'links';

export async function get(id) {
  const slice = await store.getSlice(id);
  return slice?.content ?? null;
}

export async function put(id, content) {
  if (content === null || typeof content !== 'object' || Array.isArray(content)) {
    const err = new Error('content must be an object with a tiles array');
    err.code = 'INVALID_SHAPE';
    throw err;
  }
  const slice = await store.putSlice(id, TYPE, content);
  return slice.content;
}
