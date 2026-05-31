// widgets/chrome.js — shared Widget chrome component
// ───────────────────────────────────────────────────────────────────────────
// The Widget chrome wraps every concrete widget and provides:
//   - the header (title, kind tag, pin mark)
//   - the drag handle
//   - the size badge (click to cycle)
//   - the ⋯ menu (configure / pin / remove)
//   - the body and optional foot slots
//
// Concrete widgets compose this via `components: { Widget }` and forward the
// chrome's emits (cycle / togglePin / remove / configure) up to the desktop.
// ───────────────────────────────────────────────────────────────────────────

export const SIZE_CYCLE = ['1x1', '2x1', '2x2', '1x2'];

export const Widget = {
  name: 'Widget',
  props: {
    id:           String,
    span:         { type: String, default: '1x1' },
    title:        String,
    kind:         String,
    canConfigure: { type: Boolean, default: false },
    pinned:       { type: Boolean, default: false },
    col:          { type: Number, default: null },
    row:          { type: Number, default: null },
  },
  emits: ['cycle', 'configure', 'remove', 'togglePin', 'widgetDragStart'],
  data() { return { menuOpen: false }; },
  computed: {
    spanStyle() {
      const [w, h] = this.span.split('x').map(Number);
      const style = { gridColumn: `span ${w}`, gridRow: `span ${h}` };
      if (this.col != null) {
        style.gridColumnStart = this.col;
        style.gridColumnEnd = this.col + w;
      }
      if (this.row != null) {
        style.gridRowStart = this.row;
        style.gridRowEnd = this.row + h;
      }
      return style;
    },
  },
  methods: {
    toggleMenu() { this.menuOpen = !this.menuOpen; },
    onConfigure() { this.menuOpen = false; this.$emit('configure'); },
    onRemove()    { this.menuOpen = false; this.$emit('remove'); },
    onTogglePin() { this.menuOpen = false; this.$emit('togglePin'); },
    onDragStart(e) {
      const root = this.$el;
      if (!root) return;
      const rect = root.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setDragImage(root, offsetX, offsetY);
        e.dataTransfer.setData('text/plain', this.id);
      } catch (_) {}
      this.$emit('widgetDragStart', { id: this.id, span: this.span, offsetX, offsetY });
    },
    onDocClick(e) {
      if (!this.menuOpen) return;
      if (this.$refs.menu && !this.$refs.menu.contains(e.target)) this.menuOpen = false;
    },
  },
  mounted()   { document.addEventListener('click', this.onDocClick); },
  unmounted() { document.removeEventListener('click', this.onDocClick); },
  template: /* html */ `
    <div class="widget" :class="{ 'widget-pinned': pinned }" :data-id="id" :style="spanStyle">
      <div class="widget-head">
        <div class="widget-head-l">
          <span class="widget-dot"></span>
          <span class="widget-title">{{ title }}</span>
          <span v-if="kind" class="widget-kind">{{ kind }}</span>
          <span v-if="pinned" class="widget-pin-mark" title="pinned to all desktops" aria-label="pinned">
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M7.5 1 L11 4.5 L8.5 5 L7 7 L7.5 9.5 L6 8 L2.5 11.5 L1.5 10.5 L5 7 L3.5 5.5 L6 4 L7.5 1Z" fill="currentColor"/>
            </svg>
          </span>
        </div>
        <div class="widget-head-r" ref="menu">
          <button class="widget-drag" draggable="true" @dragstart="onDragStart" title="drag to move" aria-label="drag">
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <circle cx="3" cy="3" r="1" fill="currentColor"/>
              <circle cx="3" cy="6" r="1" fill="currentColor"/>
              <circle cx="3" cy="9" r="1" fill="currentColor"/>
              <circle cx="9" cy="3" r="1" fill="currentColor"/>
              <circle cx="9" cy="6" r="1" fill="currentColor"/>
              <circle cx="9" cy="9" r="1" fill="currentColor"/>
            </svg>
          </button>
          <button class="widget-size" @click="$emit('cycle')" title="Cycle size">
            {{ span }}
          </button>
          <button class="widget-menu-btn" @click.stop="toggleMenu" title="More" aria-label="More">⋯</button>
          <div v-if="menuOpen" class="widget-menu">
            <button v-if="canConfigure" @click="onConfigure">configure</button>
            <button @click="onTogglePin">{{ pinned ? 'unpin' : 'pin to all' }}</button>
            <button class="danger" @click="onRemove">remove</button>
          </div>
        </div>
      </div>
      <div class="widget-body"><slot /></div>
      <div class="widget-foot" v-if="$slots.foot"><slot name="foot" /></div>
    </div>
  `,
};
