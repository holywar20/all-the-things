// server/widgets/voice.js — GET/PUT handler for the voice widget
import * as store from '../config-store.js';

const TYPE = 'voice';

export async function get(id) {
  const slice = await store.getSlice(id);
  return slice?.content ?? null;
}

export async function put(id, content) {
  const slice = await store.putSlice(id, TYPE, content);
  return slice.content;
}
