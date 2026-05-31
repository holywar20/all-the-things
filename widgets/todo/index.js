// widgets/todo/index.js — sectioned, collapsible, draggable checklist
// ───────────────────────────────────────────────────────────────────────────
// Config shape:
//   { sections: [ { id, label, collapsed, items: [{ id, t, done }] } ] }
// Legacy `config.items` (flat list) is migrated into a default "todo" section.
// ───────────────────────────────────────────────────────────────────────────

import { Widget } from '../chrome.js';
import { useTodoApi } from './api.js';
import { LoudError } from '../../lib/errors.js';

function sid() { return 's' + Math.random().toString(36).slice(2, 9); }

function parseSections(cfg) {
  if (cfg && Array.isArray(cfg.sections)) {
    return cfg.sections.map(s => ({
      id: s.id || sid(),
      label: s.label || 'untitled',
      collapsed: !!s.collapsed,
      items: (s.items || []).map(it => ({ id: it.id || sid(), t: it.t, done: !!it.done })),
    }));
  }
  if (cfg && Array.isArray(cfg.items)) {
    return [{
      id: sid(),
      label: 'todo',
      collapsed: false,
      items: cfg.items.map(it => ({ id: sid(), t: it.t, done: !!it.done })),
    }];
  }
  return [{
    id: sid(),
    label: 'todo',
    collapsed: false,
    items: [
      { id: sid(), t: 'drag me between sections', done: false },
      { id: sid(), t: 'click + to add a section',  done: false },
    ],
  }];
}

export const TodoWidget = {
  name: 'TodoWidget',
  components: { Widget, LoudError },
  props: ['id', 'span', 'config', 'pinned', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'togglePin'],
  setup(props) {
    return { api: useTodoApi(props.id) };
  },
  data() {
    return {
      sections: parseSections(this.config),
      drafts: {},
      drag: null,
      dropHint: null,
      renamingId: null,
      renameDraft: '',
    };
  },
  async mounted() {
    const c = await this.api.load();
    if (c) this.sections = parseSections(c);
  },
  computed: {
    open()  { return this.sections.reduce((n, s) => n + s.items.filter(i => !i.done).length, 0); },
    total() { return this.sections.reduce((n, s) => n + s.items.length, 0); },
  },
  methods: {
    persist() { this.api.save({ sections: this.sections }); },
    secById(id) { return this.sections.find(s => s.id === id); },

    setDraft(secId, v) { this.drafts[secId] = v; },
    addItem(secId) {
      const txt = (this.drafts[secId] || '').trim();
      if (!txt) return;
      const s = this.secById(secId); if (!s) return;
      s.items.push({ id: sid(), t: txt, done: false });
      this.drafts[secId] = '';
      this.persist();
    },
    toggleItem(secId, itemId) {
      const it = this.secById(secId)?.items.find(x => x.id === itemId);
      if (it) { it.done = !it.done; this.persist(); }
    },
    deleteItem(secId, itemId) {
      const s = this.secById(secId); if (!s) return;
      s.items = s.items.filter(x => x.id !== itemId);
      this.persist();
    },

    addSection() {
      this.sections.push({ id: sid(), label: 'new section', collapsed: false, items: [] });
      this.persist();
      this.$nextTick(() => this.startRename(this.sections[this.sections.length - 1].id));
    },
    deleteSection(secId) {
      const s = this.secById(secId); if (!s) return;
      if (s.items.length > 0 && !confirm(`delete "${s.label}" and its ${s.items.length} item(s)?`)) return;
      this.sections = this.sections.filter(x => x.id !== secId);
      if (this.sections.length === 0) {
        this.sections.push({ id: sid(), label: 'todo', collapsed: false, items: [] });
      }
      this.persist();
    },
    toggleCollapse(secId) {
      const s = this.secById(secId);
      if (s) { s.collapsed = !s.collapsed; this.persist(); }
    },
    startRename(secId) {
      const s = this.secById(secId); if (!s) return;
      this.renamingId = secId;
      this.renameDraft = s.label;
      this.$nextTick(() => {
        const el = this.$el?.querySelector('.todo-sec-rename');
        if (el) { el.focus(); el.select(); }
      });
    },
    commitRename() {
      if (!this.renamingId) return;
      const label = (this.renameDraft || '').trim();
      if (label) {
        const s = this.secById(this.renamingId);
        if (s) { s.label = label; this.persist(); }
      }
      this.renamingId = null;
    },
    cancelRename() { this.renamingId = null; },

    onDragStart(e, secId, itemId) {
      this.drag = { sectionId: secId, itemId };
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', itemId); } catch (_) {}
    },
    onDragOverItem(e, secId, itemId) {
      if (!this.drag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = e.currentTarget.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      const hint = { sectionId: secId, itemId, position: before ? 'before' : 'after' };
      if (this.drag.itemId === itemId) { this.dropHint = null; return; }
      this.dropHint = hint;
    },
    onDragOverSection(e, secId) {
      if (!this.drag) return;
      const s = this.secById(secId);
      if (!s) return;
      if (s.items.length === 0) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        this.dropHint = { sectionId: secId, itemId: null, position: 'end' };
        return;
      }
      const items = e.currentTarget.querySelectorAll('.todo');
      if (!items.length) return;
      const lastRect = items[items.length - 1].getBoundingClientRect();
      if (e.clientY > lastRect.bottom) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        this.dropHint = { sectionId: secId, itemId: null, position: 'end' };
      }
    },
    onDrop(e) {
      if (!this.drag || !this.dropHint) { this.clearDrag(); return; }
      e.preventDefault();
      e.stopPropagation();
      const src = this.secById(this.drag.sectionId);
      const dst = this.secById(this.dropHint.sectionId);
      if (!src || !dst) { this.clearDrag(); return; }
      const idx = src.items.findIndex(x => x.id === this.drag.itemId);
      if (idx < 0) { this.clearDrag(); return; }
      const [moved] = src.items.splice(idx, 1);
      if (this.dropHint.itemId === null) {
        dst.items.push(moved);
      } else {
        let dIdx = dst.items.findIndex(x => x.id === this.dropHint.itemId);
        if (dIdx < 0) dIdx = dst.items.length - 1;
        dst.items.splice(this.dropHint.position === 'before' ? dIdx : dIdx + 1, 0, moved);
      }
      this.clearDrag();
      this.persist();
    },
    clearDrag() { this.drag = null; this.dropHint = null; },
  },
  template: `
    <Widget :id="id" :span="span" :pinned="pinned" :col="col" :row="row" title="todo" kind="tdo"
            @cycle="$emit('cycle')" @togglePin="$emit('togglePin')" @remove="$emit('remove')">
      <LoudError v-if="api.error" :title="api.error.title" :detail="api.error.detail" />
      <div class="todo-sections">
        <div
          v-for="s in sections" :key="s.id"
          class="todo-section"
          @dragover="onDragOverSection($event, s.id)"
          @drop="onDrop"
        >
          <div class="todo-sec-head">
            <button class="todo-sec-toggle" @click="toggleCollapse(s.id)" :aria-expanded="!s.collapsed">
              <span class="todo-chev" :class="{ open: !s.collapsed }">▸</span>
            </button>
            <span v-if="renamingId !== s.id"
                  class="todo-sec-label"
                  @dblclick="startRename(s.id)"
                  title="double-click to rename">{{ s.label }}</span>
            <input v-else
                   class="todo-sec-rename mono"
                   v-model="renameDraft"
                   @keydown.enter.prevent="commitRename"
                   @keydown.esc.prevent="cancelRename"
                   @blur="commitRename" />
            <span class="todo-sec-count dim mono">
              {{ s.items.filter(i => !i.done).length }}/{{ s.items.length }}
            </span>
            <button class="todo-sec-x" @click="deleteSection(s.id)" title="delete section">×</button>
          </div>
          <div v-show="!s.collapsed" class="todo-sec-body">
            <form class="todo-add" @submit.prevent="addItem(s.id)">
              <input class="todo-input"
                     :value="drafts[s.id] || ''"
                     @input="setDraft(s.id, $event.target.value)"
                     placeholder="add item…" />
              <button type="submit" class="todo-add-btn mono"
                      :disabled="!(drafts[s.id] || '').trim()">+</button>
            </form>
            <div class="todo-items">
              <template v-for="(it, i) in s.items" :key="it.id">
                <div v-if="dropHint && dropHint.sectionId === s.id && dropHint.itemId === it.id && dropHint.position === 'before'"
                     class="todo-drop-line"></div>
                <div
                  class="todo"
                  :class="{ 'todo-done': it.done, 'todo-dragging': drag && drag.itemId === it.id, 'todo-stripe': i % 2 === 1 }"
                  draggable="true"
                  @dragstart="onDragStart($event, s.id, it.id)"
                  @dragover="onDragOverItem($event, s.id, it.id)"
                  @dragend="clearDrag"
                  @drop="onDrop"
                >
                  <span class="todo-handle mono" title="drag">⋮⋮</span>
                  <button class="todo-box" @click="toggleItem(s.id, it.id)"
                          :aria-label="it.done ? 'mark not done' : 'mark done'">
                    <span v-if="it.done" class="todo-check">✓</span>
                  </button>
                  <span class="todo-text">{{ it.t }}</span>
                  <button class="todo-x" @click="deleteItem(s.id, it.id)" title="delete">×</button>
                </div>
                <div v-if="dropHint && dropHint.sectionId === s.id && dropHint.itemId === it.id && dropHint.position === 'after'"
                     class="todo-drop-line"></div>
              </template>
              <div v-if="s.items.length === 0" class="todo-sec-empty dim mono">empty — drop here</div>
              <div v-if="dropHint && dropHint.sectionId === s.id && dropHint.position === 'end'"
                   class="todo-drop-line"></div>
              <div class="todo-tail" aria-hidden="true"></div>
            </div>
          </div>
        </div>
        <button class="todo-add-section mono" @click="addSection">+ section</button>
      </div>
      <template #foot>
        <span class="dim mono">{{ open }} open</span>
        <span class="dim mono">{{ total - open }}/{{ total }} done</span>
      </template>
    </Widget>
  `,
};
