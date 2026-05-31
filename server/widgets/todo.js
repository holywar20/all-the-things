// server/widgets/todo.js — GET/PUT handler for the todo widget
import * as store from '../config-store.js';

const TYPE = 'todo';

export async function get(id) {
  const slice = await store.getSlice(id);
  return slice?.content ?? null;
}

export async function put(id, content) {
  if (content === null || typeof content !== 'object' || Array.isArray(content)) {
    const err = new Error('content must be an object with a sections or items key');
    err.code = 'INVALID_SHAPE';
    throw err;
  }
  const slice = await store.putSlice(id, TYPE, content);
  return slice.content;
}
