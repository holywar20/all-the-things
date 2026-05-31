// widgets/links/index.js — curated grid of named link tiles
// ───────────────────────────────────────────────────────────────────────────
// Config shape:
//   { tiles: [ { id, label, url, icon } ] }
//   - id    : stable per-tile identifier (crypto.randomUUID)
//   - label : display text under the tile and the source for the letter avatar
//   - url   : the URL the tile opens in a new tab
//   - icon  : MDI icon name WITHOUT the "mdi-" prefix; null/empty falls through
//             to the favicon → letter-avatar chain.
//
// Icon priority chain:
//   1. MDI override          (tile.icon set → `<i class="mdi mdi-<icon>" />`)
//   2. Google s2 favicon     (per-tile @error flips faviconFailed[id] = true)
//   3. Letter avatar         (first letter of label, deterministic palette)
//
// Current page is transient view state — not part of api.save(). Pagination
// caps per size live in TILES_PER_PAGE; total tiles are unlimited.
// ───────────────────────────────────────────────────────────────────────────

import { Widget } from '../chrome.js';
import { useLinksApi } from './api.js';
import { LoudError } from '../../lib/errors.js';

export const TILES_PER_PAGE = {
  '1x1': 6,    // 3×2 grid of tiles
  '2x1': 12,   // 6×2 grid (wide, short)
  '1x2': 12,   // 3×4 grid (narrow, tall)
  '2x2': 24,   // 6×4 grid
};

// Small neutral palette for letter avatars. Picked deterministically by
// label hash so the same label always gets the same color.
const AVATAR_PALETTE = [
  '#5b6470', '#6b5d70', '#5d7068', '#705d5d',
  '#5d6870', '#706b5d', '#675d70', '#5d706b',
];

function tid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 't' + Math.random().toString(36).slice(2, 11);
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function parseTiles(cfg) {
  if (cfg && Array.isArray(cfg.tiles)) {
    return cfg.tiles.map(t => ({
      id:    t.id    || tid(),
      label: t.label || '',
      url:   t.url   || '',
      icon:  t.icon  || null,
    }));
  }
  return [];
}

function normalizeUrl(url) {
  if (!url) return '';
  const t = url.trim();
  if (!t) return '';
  // Already has a scheme (http://, https://, mailto:, tel:, etc.) — leave it.
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return t;
  // Bare host or path — assume https://.
  return `https://${t}`;
}

function hostOf(url) {
  if (!url) return null;
  try { return new URL(normalizeUrl(url)).hostname; }
  catch { return null; }
}

export const LinksWidget = {
  name: 'LinksWidget',
  components: { Widget, LoudError },
  props: ['id', 'span', 'config', 'pinned', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'togglePin'],

  setup(props) {
    return { api: useLinksApi(props.id) };
  },

  data() {
    return {
      tiles: parseTiles(this.config),
      page: 0,
      editing: false,
      faviconFailed: {},     // { [tileId]: true } once <img> @error fires
      drag: null,            // { id }
      dropHint: null,        // { id, position: 'before' | 'after' } | { id: null, position: 'end' }
    };
  },

  async mounted() {
    const c = await this.api.load();
    if (c) this.tiles = parseTiles(c);
    this.clampPage();
  },

  watch: {
    span() { this.clampPage(); },
  },

  computed: {
    perPage() {
      return TILES_PER_PAGE[this.span] || TILES_PER_PAGE['1x1'];
    },
    pageCount() {
      return Math.max(1, Math.ceil(this.tiles.length / this.perPage));
    },
    pageTiles() {
      const start = this.page * this.perPage;
      return this.tiles.slice(start, start + this.perPage);
    },
    gridClass() {
      // Class drives the CSS grid layout per size.
      return `links-grid links-grid-${this.span.replace('x', 'x')}`;
    },
  },

  methods: {
    persist() { this.api.save({ tiles: this.tiles }); },

    clampPage() {
      if (this.page >= this.pageCount) this.page = this.pageCount - 1;
      if (this.page < 0) this.page = 0;
    },
    prevPage() { if (this.page > 0) this.page -= 1; },
    nextPage() { if (this.page < this.pageCount - 1) this.page += 1; },
    goToPage(i) {
      if (i >= 0 && i < this.pageCount) this.page = i;
    },

    tileHref(tile) { return normalizeUrl(tile.url) || '#'; },

    // ── icon resolution ────────────────────────────────────────────────────
    hostFor(tile) { return hostOf(tile.url); },
    faviconUrl(tile) {
      const host = hostOf(tile.url);
      if (!host) return null;
      return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
    },
    iconMode(tile) {
      // 'mdi' | 'favicon' | 'letter'
      if (tile.icon && String(tile.icon).trim()) return 'mdi';
      const host = hostOf(tile.url);
      if (host && !this.faviconFailed[tile.id]) return 'favicon';
      return 'letter';
    },
    letterFor(tile) {
      const s = (tile.label || tile.url || '?').trim();
      return s.charAt(0).toUpperCase() || '?';
    },
    avatarColor(tile) {
      const seed = tile.label || tile.url || tile.id || '';
      return AVATAR_PALETTE[hashStr(seed) % AVATAR_PALETTE.length];
    },
    onFaviconError(tile) {
      this.faviconFailed = { ...this.faviconFailed, [tile.id]: true };
    },

    // ── edit mode ──────────────────────────────────────────────────────────
    openSettings() { this.editing = true; },
    closeSettings() { this.editing = false; },

    addTile() {
      this.tiles.push({ id: tid(), label: '', url: '', icon: null });
      // Jump to the page that contains the new tile so it's visible.
      this.page = Math.floor((this.tiles.length - 1) / this.perPage);
      this.persist();
    },
    removeTile(tileId) {
      this.tiles = this.tiles.filter(t => t.id !== tileId);
      this.clampPage();
      this.persist();
    },
    updateField(tileId, field, value) {
      const t = this.tiles.find(x => x.id === tileId);
      if (!t) return;
      if (field === 'icon') {
        const v = String(value || '').trim();
        t.icon = v ? v.replace(/^mdi-/, '') : null;
      } else {
        t[field] = value;
      }
      // Clear cached favicon failure if URL changed — give it another try.
      if (field === 'url' && this.faviconFailed[tileId]) {
        const f = { ...this.faviconFailed };
        delete f[tileId];
        this.faviconFailed = f;
      }
      this.persist();
    },

    // ── drag reorder (mirrors todo widget pattern) ────────────────────────
    onDragStart(e, tileId) {
      this.drag = { id: tileId };
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tileId);
      } catch (_) {}
    },
    onDragOverRow(e, tileId) {
      if (!this.drag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = e.currentTarget.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      if (this.drag.id === tileId) { this.dropHint = null; return; }
      this.dropHint = { id: tileId, position: before ? 'before' : 'after' };
    },
    onDragOverList(e) {
      if (!this.drag) return;
      const rows = e.currentTarget.querySelectorAll('.links-edit-row');
      if (!rows.length) return;
      const lastRect = rows[rows.length - 1].getBoundingClientRect();
      if (e.clientY > lastRect.bottom) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        this.dropHint = { id: null, position: 'end' };
      }
    },
    onDrop(e) {
      if (!this.drag || !this.dropHint) { this.clearDrag(); return; }
      e.preventDefault();
      e.stopPropagation();
      const srcIdx = this.tiles.findIndex(t => t.id === this.drag.id);
      if (srcIdx < 0) { this.clearDrag(); return; }
      const [moved] = this.tiles.splice(srcIdx, 1);
      if (this.dropHint.id === null) {
        this.tiles.push(moved);
      } else {
        let dIdx = this.tiles.findIndex(t => t.id === this.dropHint.id);
        if (dIdx < 0) dIdx = this.tiles.length;
        this.tiles.splice(this.dropHint.position === 'before' ? dIdx : dIdx + 1, 0, moved);
      }
      this.clearDrag();
      this.persist();
    },
    clearDrag() { this.drag = null; this.dropHint = null; },
  },

  template: /* html */ `
    <Widget :id="id" :span="span" :pinned="pinned" :col="col" :row="row"
            title="links" kind="lnk" :can-configure="true"
            @cycle="$emit('cycle')" @togglePin="$emit('togglePin')" @remove="$emit('remove')"
            @configure="openSettings">

      <LoudError v-if="api.error" :title="api.error.title" :detail="api.error.detail" />

      <!-- ── edit mode ─────────────────────────────────────────────────── -->
      <template v-if="editing">
        <div class="links-edit-head">
          <span class="mono dim">edit tiles</span>
          <a class="mono links-edit-find" href="https://materialdesignicons.com/" target="_blank" rel="noopener noreferrer">find icons →</a>
          <button class="links-edit-done mono" @click="closeSettings">done</button>
        </div>
        <div
          class="links-edit-list"
          @dragover="onDragOverList"
          @drop="onDrop"
        >
          <template v-for="t in tiles" :key="t.id">
            <div v-if="dropHint && dropHint.id === t.id && dropHint.position === 'before'" class="links-drop-line"></div>
            <div
              class="links-edit-row"
              :class="{ 'links-dragging': drag && drag.id === t.id }"
              draggable="true"
              @dragstart="onDragStart($event, t.id)"
              @dragover="onDragOverRow($event, t.id)"
              @dragend="clearDrag"
              @drop="onDrop"
            >
              <span class="links-handle mono" title="drag to reorder">⋮⋮</span>
              <input
                class="links-edit-input"
                :value="t.label"
                @input="updateField(t.id, 'label', $event.target.value)"
                placeholder="label"
              />
              <input
                class="links-edit-input"
                :value="t.url"
                @input="updateField(t.id, 'url', $event.target.value)"
                placeholder="https://…"
              />
              <input
                class="links-edit-input links-edit-icon"
                :value="t.icon || ''"
                @input="updateField(t.id, 'icon', $event.target.value)"
                placeholder="e.g. github"
              />
              <button class="links-edit-x" @click="removeTile(t.id)" title="remove">×</button>
            </div>
            <div v-if="dropHint && dropHint.id === t.id && dropHint.position === 'after'" class="links-drop-line"></div>
          </template>
          <div v-if="dropHint && dropHint.position === 'end'" class="links-drop-line"></div>
          <div v-if="tiles.length === 0" class="links-edit-empty dim mono">no tiles — click "+ add tile"</div>
        </div>
        <button class="links-add-btn mono" @click="addTile">+ add tile</button>
      </template>

      <!-- ── view mode ─────────────────────────────────────────────────── -->
      <template v-else>
        <div v-if="tiles.length === 0" class="links-empty">
          <div class="links-empty-title">no links yet</div>
          <div class="links-empty-sub dim mono">open ⋯ → configure to add tiles</div>
          <button class="btn-min" @click="openSettings">add tiles</button>
        </div>
        <template v-else>
          <div :class="gridClass">
            <a
              v-for="t in pageTiles"
              :key="t.id"
              class="links-tile"
              :href="tileHref(t)"
              target="_blank"
              rel="noopener noreferrer"
              :title="t.url"
            >
              <span class="links-icon-wrap">
                <i v-if="iconMode(t) === 'mdi'" :class="['mdi', 'mdi-' + t.icon]"></i>
                <img
                  v-else-if="iconMode(t) === 'favicon'"
                  class="links-favicon"
                  :src="faviconUrl(t)"
                  :alt="t.label"
                  @error="onFaviconError(t)"
                  referrerpolicy="no-referrer"
                />
                <span
                  v-else
                  class="links-letter"
                  :style="{ background: avatarColor(t) }"
                >{{ letterFor(t) }}</span>
              </span>
              <span class="links-label">{{ t.label || hostFor(t) || 'untitled' }}</span>
            </a>
          </div>
          <div v-if="pageCount > 1" class="links-pager mono">
            <button
              class="links-pager-arrow"
              :disabled="page === 0"
              @click="prevPage"
              aria-label="previous page"
            >‹</button>
            <span class="links-pager-dots">
              <button
                v-for="i in pageCount"
                :key="i"
                class="links-pager-dot"
                :class="{ 'links-pager-dot-active': (i - 1) === page }"
                @click="goToPage(i - 1)"
                :aria-label="'page ' + i"
              >{{ (i - 1) === page ? '•' : '○' }}</button>
            </span>
            <button
              class="links-pager-arrow"
              :disabled="page >= pageCount - 1"
              @click="nextPage"
              aria-label="next page"
            >›</button>
          </div>
        </template>
      </template>

      <template #foot>
        <span class="dim mono">{{ tiles.length }} link{{ tiles.length === 1 ? '' : 's' }}</span>
        <span v-if="pageCount > 1 && !editing" class="dim mono">page {{ page + 1 }} / {{ pageCount }}</span>
      </template>
    </Widget>
  `,
};
