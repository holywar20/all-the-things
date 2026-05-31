// app.js — All The Things root
// ───────────────────────────────────────────────────────────────────────────
// Single deployable: one default desktop ('home'), the user can add more
// desktops and add / configure / remove widgets within each.
//
// Layout shape (persisted to /api/layout):
//   {
//     current: <index>,
//     pinned: [ { id, type, span, col, row } ],
//     desktops: [
//       {
//         name: 'home',
//         note: 'optional subtitle',
//         widgets: [ { id, type, span, col, row } ]
//       },
//       ...
//     ]
//   }
//
// Widget content is owned by each widget's composable (use<Type>Api), which
// persists to /api/widgets/<type>/:id independently. The root holds layout
// only — no widget config awareness.
//
// Layout: strict 4×3 grid. Widget spans are 1x1 / 2x1 / 1x2 / 2x2. Every
// widget has explicit (col, row) anchoring its top-left cell. Drag, resize,
// and add operations validate against the current effective layout (pinned
// + this desktop's widgets) and refuse changes that don't fit.
// ───────────────────────────────────────────────────────────────────────────

import { createApp, ref, reactive, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { widgetTypes, widgetCatalog, SIZE_CYCLE } from './widgets/index.js';
import {
  useTweaks,
  TweaksPanel, TweakSection, TweakSlider,
  TweakRadio, TweakToggle, TweakColor,
} from './tweaks/tweaks.js';
import { identity, apiError, bootAuth, logout } from './auth/state.js';
import { AuthWall } from './auth/wall.js';
import { LoudError } from './lib/errors.js';

// ─── layout constants + helpers ────────────────────────────────────────────
const GRID_COLS = 4;
const GRID_ROWS = 3;

function parseSpan(span) {
  const [w, h] = (span || '1x1').split('x').map(Number);
  return { w, h };
}

function rectsOverlap(a, b) {
  return (
    a.col <= b.col + b.w - 1 && a.col + a.w - 1 >= b.col &&
    a.row <= b.row + b.h - 1 && a.row + a.h - 1 >= b.row
  );
}

function canPlace(span, col, row, others, excludeId) {
  const { w, h } = parseSpan(span);
  if (col < 1 || row < 1 || col + w - 1 > GRID_COLS || row + h - 1 > GRID_ROWS) return false;
  const target = { col, row, w, h };
  for (const o of others) {
    if (o.id === excludeId) continue;
    if (o.col == null || o.row == null) continue;
    const { w: ow, h: oh } = parseSpan(o.span);
    if (rectsOverlap(target, { col: o.col, row: o.row, w: ow, h: oh })) return false;
  }
  return true;
}

function findFirstFit(span, others, excludeId) {
  for (let r = 1; r <= GRID_ROWS; r++) {
    for (let c = 1; c <= GRID_COLS; c++) {
      if (canPlace(span, c, r, others, excludeId)) return { col: c, row: r };
    }
  }
  return null;
}

function autoPack(widgets, blockers = []) {
  const placed = [...blockers.filter(b => b.col != null && b.row != null)];
  for (const w of widgets) {
    if (w.col != null && w.row != null && canPlace(w.span, w.col, w.row, placed, w.id)) {
      placed.push(w);
      continue;
    }
    const fit = findFirstFit(w.span, placed, w.id);
    if (fit) { w.col = fit.col; w.row = fit.row; placed.push(w); }
    else     { w.col = null;    w.row = null; }
  }
}

// ─── persistence ───────────────────────────────────────────────────────────
function uid() { return Math.random().toString(36).slice(2, 9); }

function defaultState() {
  const s = {
    current: 0,
    pinned: [],
    desktops: [
      {
        name: 'home',
        note: 'your panel',
        widgets: [
          { id: uid(), type: 'todo',       span: '1x2', col: null, row: null },
          { id: uid(), type: 'scratchpad', span: '2x1', col: null, row: null },
          { id: uid(), type: 'media',      span: '2x1', col: null, row: null },
        ],
      },
    ],
  };
  for (const d of s.desktops) autoPack(d.widgets, s.pinned);
  return s;
}

function normalizeWidget(w) {
  return {
    id:   w.id   || uid(),
    type: w.type,
    span: SIZE_CYCLE.includes(w.span) ? w.span : '1x1',
    col:  (typeof w.col === 'number') ? w.col : null,
    row:  (typeof w.row === 'number') ? w.row : null,
  };
}

function buildLayoutSnapshot(s) {
  return {
    current: s.current,
    pinned:  s.pinned.map(w => ({ id: w.id, type: w.type, span: w.span, col: w.col, row: w.row })),
    desktops: s.desktops.map(d => ({
      name:    d.name,
      note:    d.note,
      widgets: d.widgets.map(w => ({ id: w.id, type: w.type, span: w.span, col: w.col, row: w.row })),
    })),
  };
}

async function loadLayout() {
  try {
    const res = await fetch('/api/layout');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.warn('[app] loadLayout failed — using defaults:', e);
    return null;
  }
}

let _saveTimer = null;
function saveLayout(snapshot) {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(async () => {
    try {
      await fetch('/api/layout', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot),
      });
    } catch (e) {
      console.warn('[app] saveLayout failed:', e);
    }
  }, 300);
}

function applyLayout(data, state) {
  if (!data || !Array.isArray(data.desktops)) return;

  const pinned = (data.pinned || []).map(normalizeWidget);
  autoPack(pinned, []);

  const desktops = data.desktops.map(d => {
    const widgets = (d.widgets || []).map(normalizeWidget);
    autoPack(widgets, pinned);
    return { name: d.name || 'desktop', note: d.note || '', widgets };
  });

  const current = (typeof data.current === 'number' && data.current >= 0 && data.current < desktops.length)
    ? data.current : 0;

  state.pinned.splice(0, state.pinned.length, ...pinned);
  state.desktops.splice(0, state.desktops.length, ...desktops);
  state.current = current;
}

// ─── tweak defaults ────────────────────────────────────────────────────────
const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "accent": "#8b5cf6",
  "pattern": "dots",
  "gap": 14,
  "radius": 10
}/*EDITMODE-END*/;

// ─── desktop component ─────────────────────────────────────────────────────
const Desktop = {
  name: 'Desktop',
  props: {
    desktop:        { type: Object, required: true },
    pinnedWidgets:  { type: Array,  default: () => [] },
    dragWidget:     { type: Object, default: null },
    dropTarget:     { type: Object, default: null },
    flashInvalidId: { type: String, default: null },
    isCurrent:      { type: Boolean, default: false },
  },
  emits: ['cycle', 'remove', 'add', 'toggle-pin', 'widget-drag-start', 'grid-drag-over', 'grid-drop', 'grid-drag-leave'],
  computed: {
    effective() { return [...this.pinnedWidgets, ...this.desktop.widgets]; },
    // Every free 1×1 cell in the grid, in row-major order. One add-widget
    // tile is rendered per cell so the user can choose where the new widget
    // lands instead of trusting a first-fit fallback.
    emptyCells() {
      const cells = [];
      for (let r = 1; r <= GRID_ROWS; r++) {
        for (let c = 1; c <= GRID_COLS; c++) {
          if (canPlace('1x1', c, r, this.effective)) cells.push({ col: c, row: r });
        }
      }
      return cells;
    },
  },
  methods: {
    componentFor(type) { return widgetTypes[type] || widgetTypes.empty; },
    indicatorStyle() {
      if (!this.dropTarget) return {};
      const { w, h } = parseSpan(this.dragWidget?.span || '1x1');
      return {
        gridColumnStart: this.dropTarget.col,
        gridColumnEnd:   this.dropTarget.col + w,
        gridRowStart:    this.dropTarget.row,
        gridRowEnd:      this.dropTarget.row + h,
      };
    },
    onGridDragOver(e) { if (this.dragWidget) this.$emit('grid-drag-over', e); },
    onGridDrop(e)     { if (this.dragWidget) this.$emit('grid-drop', e); },
  },
  template: /* html */ `
    <section class="desktop" :data-screen-label="desktop.name">
      <div
        class="grid"
        :data-dragging="dragWidget ? 'true' : null"
        @dragover.prevent="onGridDragOver"
        @drop.prevent="onGridDrop"
      >
        <template v-if="dragWidget">
          <div
            v-for="i in 12" :key="'ghost-' + i"
            class="grid-ghost"
            :style="{ gridColumnStart: ((i - 1) % 4) + 1, gridRowStart: Math.floor((i - 1) / 4) + 1 }"
          ></div>
        </template>
        <div
          v-if="dropTarget"
          class="grid-drop"
          :class="{ 'grid-drop-invalid': !dropTarget.valid }"
          :style="indicatorStyle()"
        ></div>
        <component
          v-for="w in pinnedWidgets"
          :key="'pin-' + w.id"
          :is="componentFor(w.type)"
          :id="w.id"
          :span="w.span"
          :col="w.col"
          :row="w.row"
          :pinned="true"
          :class="{ 'widget-flash-invalid': flashInvalidId === w.id, 'widget-dragging': dragWidget && dragWidget.id === w.id }"
          @cycle="$emit('cycle', w.id)"
          @remove="$emit('remove', w.id)"
          @togglePin="$emit('toggle-pin', w.id)"
          @widgetDragStart="(payload) => $emit('widget-drag-start', payload)"
        />
        <component
          v-for="w in desktop.widgets"
          :key="w.id"
          :is="componentFor(w.type)"
          :id="w.id"
          :span="w.span"
          :col="w.col"
          :row="w.row"
          :pinned="false"
          :class="{ 'widget-flash-invalid': flashInvalidId === w.id, 'widget-dragging': dragWidget && dragWidget.id === w.id }"
          @cycle="$emit('cycle', w.id)"
          @remove="$emit('remove', w.id)"
          @togglePin="$emit('toggle-pin', w.id)"
          @widgetDragStart="(payload) => $emit('widget-drag-start', payload)"
        />
        <template v-if="!dragWidget">
          <component
            v-for="cell in emptyCells"
            :key="'add-' + desktop.name + '-' + cell.col + '-' + cell.row"
            :is="componentFor('empty')"
            :id="'add-' + desktop.name + '-' + cell.col + '-' + cell.row"
            span="1x1"
            :col="cell.col"
            :row="cell.row"
            :config="{}"
            @pick="(key) => $emit('add', key, cell)"
          />
        </template>
      </div>
      <div class="desktop-watermark mono">
        <span class="dim">desktop</span>
        <span>{{ desktop.name }}</span>
      </div>
    </section>
  `,
};

// ─── top bar ───────────────────────────────────────────────────────────────
const TopBar = {
  name: 'TopBar',
  props: {
    desktops: { type: Array,  required: true },
    current:  { type: Number, required: true },
    identity: { type: Object, default: null },
  },
  emits: ['select', 'add', 'rename', 'remove', 'logout'],
  data() { return { now: new Date(), timer: null, editing: -1, draftName: '' }; },
  mounted()   { this.timer = setInterval(() => this.now = new Date(), 30000); },
  unmounted() { clearInterval(this.timer); },
  computed: {
    time() { return this.now.toTimeString().slice(0, 5); },
    here() { return this.desktops[this.current]; },
  },
  methods: {
    startRename(i) {
      this.editing = i;
      this.draftName = this.desktops[i].name;
      nextTick(() => { this.$refs.renameInput?.[0]?.focus(); this.$refs.renameInput?.[0]?.select(); });
    },
    commitRename() {
      const name = (this.draftName || '').trim().toLowerCase().replace(/\s+/g, '-');
      if (name && this.editing >= 0) this.$emit('rename', this.editing, name);
      this.editing = -1;
    },
    cancelRename() { this.editing = -1; },
  },
  template: `
    <header class="topbar">
      <div class="topbar-l">
        <span class="brand">all the things</span>
        <span class="brand-sep mono">/</span>
        <span class="brand-current mono">{{ here ? here.name : '—' }}</span>
        <span v-if="here && here.note" class="brand-note dim mono">{{ here.note }}</span>
      </div>
      <div class="topbar-c">
        <div class="dots">
          <div
            v-for="(d, i) in desktops" :key="d.name + i"
            class="dot-wrap"
          >
            <button
              class="dot" :class="{ 'dot-active': i === current }"
              :title="d.name"
              @click="$emit('select', i)"
              @dblclick="startRename(i)"
            >
              <span class="dot-inner"></span>
              <span v-if="editing !== i" class="dot-label mono">{{ d.name }}</span>
              <input
                v-else
                ref="renameInput"
                class="dot-rename mono"
                v-model="draftName"
                @keydown.enter.prevent="commitRename"
                @keydown.esc.prevent="cancelRename"
                @blur="commitRename"
                @click.stop
              />
            </button>
            <button
              v-if="i === current && desktops.length > 1"
              class="dot-x mono"
              @click.stop="$emit('remove', i)"
              title="remove desktop"
            >×</button>
          </div>
          <button class="dot dot-add mono" @click="$emit('add')" title="add desktop">+</button>
        </div>
      </div>
      <div class="topbar-r">
        <div class="search">
          <span class="search-icon mono">⌕</span>
          <span class="search-ph dim">search everything</span>
          <span class="search-kbd mono">⌘K</span>
        </div>
        <div class="clock-mini mono">{{ time }}</div>
        <button
          v-if="identity"
          class="logout-btn mono"
          :title="'sign out — ' + identity.email"
          @click="$emit('logout')"
        >⏻</button>
      </div>
    </header>
  `,
};

// ─── root app ──────────────────────────────────────────────────────────────
const App = {
  name: 'App',
  components: {
    Desktop, TopBar, AuthWall, LoudError,
    TweaksPanel, TweakSection, TweakSlider,
    TweakRadio, TweakToggle, TweakColor,
  },
  setup() {
    const { state: t, set: setTweak } = useTweaks(TWEAK_DEFAULTS);

    const state    = reactive(defaultState());
    const ready    = ref(false);
    const stageRef = ref(null);

    const dragWidget     = ref(null);
    const dropTarget     = ref(null);
    const flashInvalidId = ref(null);

    // Save on any state mutation, but only after the initial load completes.
    watch(state, (s) => {
      if (!ready.value) return;
      saveLayout(buildLayoutSnapshot(s));
    }, { deep: true });

    // ─── tweaks → css ──────────────────────────────────────────────────────
    function syncTweaks() {
      const root = document.documentElement;
      root.style.setProperty('--accent', t.accent);
      root.style.setProperty('--gap',    t.gap + 'px');
      root.style.setProperty('--radius', t.radius + 'px');
      root.setAttribute('data-pattern',  t.pattern);
    }
    onMounted(syncTweaks);
    const _origSet = setTweak;
    function set(k, v) { _origSet(k, v); syncTweaks(); }

    // ─── navigation ────────────────────────────────────────────────────────
    function goTo(i) {
      if (i < 0 || i >= state.desktops.length) return;
      state.current = i;
      nextTick(() => {
        const stage = stageRef.value;
        if (!stage) return;
        stage.scrollTo({ left: i * stage.clientWidth, behavior: 'smooth' });
      });
    }

    let rafId = 0;
    function onScroll() {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const stage = stageRef.value;
        if (!stage) return;
        const i = Math.round(stage.scrollLeft / stage.clientWidth);
        if (i !== state.current && i >= 0 && i < state.desktops.length) state.current = i;
      });
    }

    function onKey(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      if (e.key === 'ArrowRight') { e.preventDefault(); goTo(Math.min(state.current + 1, state.desktops.length - 1)); }
      if (e.key === 'ArrowLeft')  { e.preventDefault(); goTo(Math.max(state.current - 1, 0)); }
    }

    async function initLayout() {
      if (ready.value) return;
      const data = await loadLayout();
      if (data) {
        applyLayout(data, state);
        nextTick(() => goTo(state.current));
      }
      ready.value = true;
    }

    onMounted(async () => {
      stageRef.value?.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('keydown', onKey);

      // Only hit /api/layout when there is a session. If identity is null
      // the AuthWall is rendering and /api/* calls would 401 → bounce.
      if (identity.value) await initLayout();
    });

    // When identity transitions null → signed-in (post-OAuth callback, or
    // restored from cookie on a fresh load), kick off the layout fetch.
    watch(identity, async (val, prev) => {
      if (val && !prev) await initLayout();
    });

    onUnmounted(() => {
      stageRef.value?.removeEventListener('scroll', onScroll);
      window.removeEventListener('keydown', onKey);
    });

    // ─── widget ops ────────────────────────────────────────────────────────
    function findWidget(id) {
      const pi = state.pinned.findIndex(w => w.id === id);
      if (pi >= 0) return { arr: state.pinned, idx: pi, isPinned: true };
      for (const d of state.desktops) {
        const i = d.widgets.findIndex(w => w.id === id);
        if (i >= 0) return { arr: d.widgets, idx: i, isPinned: false };
      }
      return null;
    }
    function effectiveLayout(desktopIdx) {
      return [...state.pinned, ...state.desktops[desktopIdx].widgets];
    }
    function flashInvalid(id) {
      flashInvalidId.value = id;
      setTimeout(() => { if (flashInvalidId.value === id) flashInvalidId.value = null; }, 450);
    }
    function cycleWidget(id) {
      const r = findWidget(id); if (!r) return;
      const w = r.arr[r.idx];
      const desktopsToCheck = r.isPinned
        ? state.desktops.map((_, i) => i)
        : [state.desktops.findIndex(d => d.widgets.some(x => x.id === id))];
      const startIdx = SIZE_CYCLE.indexOf(w.span);
      for (let step = 1; step <= SIZE_CYCLE.length; step++) {
        const next = SIZE_CYCLE[(startIdx + step) % SIZE_CYCLE.length];
        const fits = desktopsToCheck.every(di =>
          di >= 0 && canPlace(next, w.col, w.row, effectiveLayout(di), id)
        );
        if (fits) { w.span = next; return; }
      }
      flashInvalid(id);
    }
    function removeWidget(id) {
      const r = findWidget(id); if (!r) return;
      r.arr.splice(r.idx, 1);
    }
    function togglePin(id) {
      const r = findWidget(id); if (!r) return;
      const [w] = r.arr.splice(r.idx, 1);
      if (r.isPinned) {
        const others = state.desktops[state.current].widgets;
        if (!canPlace(w.span, w.col, w.row, [...state.pinned, ...others], w.id)) {
          const fit = findFirstFit(w.span, [...state.pinned, ...others], w.id);
          if (fit) { w.col = fit.col; w.row = fit.row; }
          else     { w.col = null;    w.row = null; }
        }
        state.desktops[state.current].widgets.push(w);
      } else {
        const fitsEverywhere = state.desktops.every((d, i) => {
          const layout = [...state.pinned, ...d.widgets.filter(x => x.id !== id)];
          return canPlace(w.span, w.col, w.row, layout, w.id);
        });
        if (!fitsEverywhere) {
          let found = null;
          outer: for (let r = 1; r <= GRID_ROWS && !found; r++) {
            for (let c = 1; c <= GRID_COLS; c++) {
              const okEverywhere = state.desktops.every((d) => {
                const layout = [...state.pinned, ...d.widgets.filter(x => x.id !== id)];
                return canPlace(w.span, c, r, layout, w.id);
              });
              if (okEverywhere) { found = { col: c, row: r }; break outer; }
            }
          }
          if (found) { w.col = found.col; w.row = found.row; }
          else       { w.col = null; w.row = null; }
        }
        state.pinned.push(w);
      }
    }
    function addWidget(desktopIdx, typeKey, hint) {
      if (!widgetCatalog.find(c => c.key === typeKey)) return;
      const others = effectiveLayout(desktopIdx);
      // Honor the clicked cell when supplied and still free; fall back to
      // first-fit otherwise (race-safe — the click could have arrived after
      // a drop filled that cell).
      let placement = null;
      if (hint && typeof hint.col === 'number' && typeof hint.row === 'number'
          && canPlace('1x1', hint.col, hint.row, others)) {
        placement = { col: hint.col, row: hint.row };
      } else {
        placement = findFirstFit('1x1', others);
      }
      if (!placement) return;
      state.desktops[desktopIdx].widgets.push({
        id:   uid(),
        type: typeKey,
        span: '1x1',
        col:  placement.col,
        row:  placement.row,
      });
    }

    // ─── drag-to-position ──────────────────────────────────────────────────
    function onWidgetDragStart(payload) {
      dragWidget.value = payload;
      dropTarget.value = null;
    }
    function onGridDragOver(e) {
      if (!dragWidget.value) return;
      const grid = e.currentTarget;
      const rect = grid.getBoundingClientRect();
      const cellW = rect.width / GRID_COLS;
      const cellH = rect.height / GRID_ROWS;
      const x = e.clientX - rect.left - (dragWidget.value.offsetX || 0);
      const y = e.clientY - rect.top  - (dragWidget.value.offsetY || 0);
      const { w, h } = parseSpan(dragWidget.value.span);
      let col = Math.round(x / cellW) + 1;
      let row = Math.round(y / cellH) + 1;
      col = Math.max(1, Math.min(GRID_COLS - w + 1, col));
      row = Math.max(1, Math.min(GRID_ROWS - h + 1, row));
      const valid = canPlace(dragWidget.value.span, col, row,
                             effectiveLayout(state.current), dragWidget.value.id);
      dropTarget.value = { col, row, valid };
      e.dataTransfer.dropEffect = valid ? 'move' : 'none';
    }
    function onGridDrop(e) {
      if (!dragWidget.value || !dropTarget.value) { clearDrag(); return; }
      if (dropTarget.value.valid) {
        const r = findWidget(dragWidget.value.id);
        if (r) {
          const w = r.arr[r.idx];
          w.col = dropTarget.value.col;
          w.row = dropTarget.value.row;
        }
      } else {
        flashInvalid(dragWidget.value.id);
      }
      clearDrag();
    }
    function clearDrag() { dragWidget.value = null; dropTarget.value = null; }
    onMounted(() => { window.addEventListener('dragend', clearDrag); });
    onUnmounted(() => { window.removeEventListener('dragend', clearDrag); });

    // ─── desktop ops ───────────────────────────────────────────────────────
    function addDesktop() {
      const base = 'desktop';
      let i = state.desktops.length + 1;
      let name = `${base}-${i}`;
      const taken = new Set(state.desktops.map(d => d.name));
      while (taken.has(name)) { i++; name = `${base}-${i}`; }
      state.desktops.push({ name, note: '', widgets: [] });
      goTo(state.desktops.length - 1);
    }
    function renameDesktop(idx, name) {
      const taken = new Set(state.desktops.map((d, i) => i === idx ? null : d.name));
      let final = name;
      let n = 2;
      while (taken.has(final)) { final = `${name}-${n}`; n++; }
      state.desktops[idx].name = final;
    }
    function removeDesktop(idx) {
      if (state.desktops.length <= 1) return;
      state.desktops.splice(idx, 1);
      if (state.current >= state.desktops.length) state.current = state.desktops.length - 1;
      nextTick(() => goTo(state.current));
    }

    function resetAll() {
      if (!confirm('reset all desktops and widgets to defaults? this cannot be undone.')) return;
      const fresh = defaultState();
      state.pinned.splice(0, state.pinned.length);
      state.desktops.splice(0, state.desktops.length, ...fresh.desktops);
      state.current = 0;
      nextTick(() => goTo(0));
    }

    return {
      t, set, state, stageRef,
      dragWidget, dropTarget, flashInvalidId,
      goTo, cycleWidget, removeWidget, addWidget, togglePin,
      addDesktop, renameDesktop, removeDesktop, resetAll,
      onWidgetDragStart, onGridDragOver, onGridDrop,
      identity, apiError, logout,
    };
  },
  template: /* html */ `
    <AuthWall v-if="!identity" />
    <div v-else class="app">
      <LoudError v-if="apiError"
                 title="api unreachable"
                 :detail="apiError.url + ' · HTTP ' + apiError.status" />
      <TopBar
        :desktops="state.desktops"
        :current="state.current"
        :identity="identity"
        @select="goTo"
        @add="addDesktop"
        @rename="renameDesktop"
        @remove="removeDesktop"
        @logout="logout"
      />

      <div class="stage" ref="stageRef">
        <Desktop
          v-for="(d, i) in state.desktops" :key="d.name + i"
          :desktop="d"
          :pinned-widgets="state.pinned"
          :drag-widget="i === state.current ? dragWidget : null"
          :drop-target="i === state.current ? dropTarget : null"
          :flash-invalid-id="flashInvalidId"
          :is-current="i === state.current"
          @cycle="cycleWidget"
          @remove="removeWidget"
          @toggle-pin="togglePin"
          @widget-drag-start="onWidgetDragStart"
          @grid-drag-over="onGridDragOver"
          @grid-drop="onGridDrop"
          @add="(key, hint) => addWidget(i, key, hint)"
        />
      </div>

      <footer class="botbar">
        <div class="botbar-l mono dim">
          <span>drag widgets to move</span><span>·</span>
          <span>dbl-click tab to rename</span><span>·</span>
          <span>← → switch desktop</span>
        </div>
        <div class="botbar-r mono dim">
          <span>{{ state.current + 1 }} / {{ state.desktops.length }}</span>
          <span>·</span>
          <span>{{ state.desktops[state.current]?.widgets.length || 0 }} widgets</span>
        </div>
      </footer>

      <TweaksPanel title="Tweaks">
        <TweakSection label="Accent" />
        <TweakColor
          label="color"
          :value="t.accent"
          :options="['#8b5cf6', '#a78bfa', '#f0a868', '#8ab4f8', '#a3d977', '#e88fb4', '#e5e5e5']"
          @update:value="(v) => set('accent', v)"
        />
        <TweakSection label="Grid" />
        <TweakSlider label="gap"    :value="t.gap"    :min="6"  :max="28" :step="2" unit="px"
                     @update:value="(v) => set('gap', v)" />
        <TweakSlider label="radius" :value="t.radius" :min="0"  :max="20" :step="1" unit="px"
                     @update:value="(v) => set('radius', v)" />
        <TweakSection label="Backdrop" />
        <TweakRadio label="pattern" :value="t.pattern"
                    :options="['dots', 'grid', 'none']"
                    @update:value="(v) => set('pattern', v)" />
        <TweakSection label="Data" />
        <div class="twk-row">
          <button class="btn-min" style="width: 100%" @click="resetAll">reset all</button>
        </div>
      </TweaksPanel>
    </div>
  `,
};

// ─── mount ─────────────────────────────────────────────────────────────────
// Run the auth boot before mounting so the AuthWall doesn't flash for users
// who already have a live cookie session. bootAuth() also clears the
// callback URL params if we just got back from Google.
await bootAuth();
createApp(App).mount('#app');
