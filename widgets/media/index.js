// widgets/media/index.js — YouTube embed widget
// ───────────────────────────────────────────────────────────────────────────
// Extracts a YouTube video id from any common URL shape, embeds via iframe.
// ───────────────────────────────────────────────────────────────────────────

import { Widget } from '../chrome.js';
import { useMediaApi } from './api.js';
import { LoudError } from '../../lib/errors.js';

function extractYouTubeId(url) {
  if (!url) return null;
  try {
    const u = new URL(url.trim());
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.slice(1).split('/')[0];
      return id || null;
    }
    if (u.hostname.includes('youtube.com')) {
      const v = u.searchParams.get('v');
      if (v) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      const i = parts.findIndex(p => ['embed', 'shorts', 'live', 'v'].includes(p));
      if (i >= 0 && parts[i + 1]) return parts[i + 1];
    }
  } catch (_) {
    if (/^[a-zA-Z0-9_-]{11}$/.test(url.trim())) return url.trim();
  }
  return null;
}

export const MediaWidget = {
  name: 'MediaWidget',
  components: { Widget, LoudError },
  props: ['id', 'span', 'config', 'pinned', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'togglePin'],
  setup(props) {
    return { api: useMediaApi(props.id) };
  },
  data() {
    const url = (this.config && this.config.url) || '';
    return {
      editing: false,
      draftUrl: url,
      localUrl: url,
    };
  },
  async mounted() {
    const c = await this.api.load();
    if (c && typeof c.url === 'string') {
      this.localUrl = c.url;
      this.draftUrl = c.url;
    }
  },
  computed: {
    videoId()  { return extractYouTubeId(this.localUrl); },
    embedSrc() {
      return this.videoId
        ? `https://www.youtube.com/embed/${this.videoId}?modestbranding=1&rel=0`
        : '';
    },
  },
  methods: {
    openEdit() { this.draftUrl = this.localUrl; this.editing = true; },
    saveEdit() {
      this.localUrl = this.draftUrl.trim();
      this.api.save({ url: this.localUrl });
      this.editing = false;
    },
    clearUrl() {
      this.localUrl = '';
      this.api.save({ url: '' });
      this.editing = false;
    },
  },
  template: `
    <Widget :id="id" :span="span" :pinned="pinned" :col="col" :row="row" title="media" kind="vid"
            :can-configure="true"
            @cycle="$emit('cycle')" @togglePin="$emit('togglePin')" @remove="$emit('remove')"
            @configure="openEdit">
      <LoudError v-if="api.error" :title="api.error.title" :detail="api.error.detail" />
      <div v-if="editing" class="media-edit">
        <label class="dim mono media-edit-lbl">youtube url or id</label>
        <input
          class="media-input"
          v-model="draftUrl"
          placeholder="https://youtube.com/watch?v=…"
          @keydown.enter.prevent="saveEdit"
          @keydown.esc.prevent="editing = false"
          autofocus
        />
        <div class="media-edit-row">
          <button class="btn-min" @click="saveEdit">save</button>
          <button class="btn-min" @click="editing = false">cancel</button>
          <button class="btn-min danger" @click="clearUrl" v-if="localUrl">clear</button>
        </div>
      </div>
      <template v-else>
        <div v-if="embedSrc" class="media-frame">
          <iframe
            :src="embedSrc"
            frameborder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowfullscreen
            referrerpolicy="strict-origin-when-cross-origin"
          ></iframe>
        </div>
        <div v-else class="media-empty">
          <div class="media-empty-title">no video</div>
          <div class="media-empty-sub dim mono">paste a youtube url to get started</div>
          <button class="btn-min" @click="openEdit">add url</button>
        </div>
      </template>
    </Widget>
  `,
};
