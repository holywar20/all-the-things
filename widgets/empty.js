// widgets/empty.js — the "+ add widget" tile and picker
// ───────────────────────────────────────────────────────────────────────────
// Click → opens the picker. The picker reads its choices from
// `EmptyWidget.catalog`, which the registry (widgets/index.js) injects at
// startup. Doing it this way keeps the empty tile decoupled from the catalog
// — it doesn't need to know which widget types exist.
//
// One of these tiles is rendered for every unused 1×1 cell on the current
// desktop (see `emptyCells` in app.js's Desktop component). Clicking
// emits `pick` with the chosen type key; the parent threads the tile's
// own (col, row) so the new widget lands exactly where the user clicked.
// ───────────────────────────────────────────────────────────────────────────

export const EmptyWidget = {
  name: 'EmptyWidget',
  props: ['id', 'span', 'config', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'pick'],
  data() { return { pickerOpen: false, pickerUp: false }; },
  computed: {
    emptyStyle() {
      const [w, h] = this.span.split('x').map(Number);
      const s = { gridColumn: `span ${w}`, gridRow: `span ${h}` };
      if (this.col != null) { s.gridColumnStart = this.col; s.gridColumnEnd = this.col + w; }
      if (this.row != null) { s.gridRowStart    = this.row; s.gridRowEnd    = this.row + h; }
      return s;
    },
  },
  methods: {
    onDocClick(e) {
      if (!this.pickerOpen) return;
      if (this.$refs.picker && !this.$refs.picker.contains(e.target)) this.pickerOpen = false;
    },
    togglePicker() {
      if (this.pickerOpen) { this.pickerOpen = false; return; }
      // decide drop direction based on space below the tile
      const root = this.$el;
      const PICKER_H = 240; // rough
      if (root) {
        const rect = root.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        this.pickerUp = spaceBelow < PICKER_H;
      } else {
        this.pickerUp = false;
      }
      this.pickerOpen = true;
    },
    choose(key) { this.pickerOpen = false; this.$emit('pick', key); },
  },
  mounted()   { document.addEventListener('click', this.onDocClick); },
  unmounted() { document.removeEventListener('click', this.onDocClick); },
  template: /* html */`
    <div class="widget widget-empty" :data-id="id" :style="emptyStyle">
      <button class="empty-inner" @click.stop="togglePicker" ref="picker">
        <span class="empty-plus">+</span>
        <span class="empty-label dim mono">add widget</span>
        <div v-if="pickerOpen" class="picker" :class="{ 'picker-up': pickerUp }" @click.stop>
          <div class="picker-hd dim mono">pick a widget</div>
          <button v-for="w in $options.catalog" :key="w.key"
                  class="picker-row" @click="choose(w.key)">
            <span class="picker-label">{{ w.label }}</span>
            <span class="picker-hint dim mono">{{ w.hint }}</span>
          </button>
        </div>
      </button>
    </div>
  `,
  // Catalog injected by widgets/index.js (the registry) before mount.
  catalog: [],
};
