// widgets/voice/index.js — text-to-speech reader with file-tree browser
// ───────────────────────────────────────────────────────────────────────────
// Dual-mode shell: browser (navigate/select docs or paste markdown) and reader
// (sentence-segmented playback with read-along highlight and tap-to-reread).
// Source is pasted text (Phase 4) pending real Drive integration (Phase 5).
// TTS backend is the mock service in ./tts.js; swap to a real backend by
// changing the import — widget internals are unchanged.
//
// The FileTree sub-component is co-located here pending the open decision on
// whether to extract it as shared infrastructure (see plan open question
// "Shared file-navigable sub-component"). Written generic over node shape so
// extraction is a copy-and-rename, not a redesign.
// ───────────────────────────────────────────────────────────────────────────

import { Widget }        from '../chrome.js';
import { createMockTTS } from './tts.js';
import { useVoiceApi }   from './api.js';
import { LoudError }     from '../../lib/errors.js';

const MOCK_TREE = [
  { type: 'folder', name: 'articles', path: '/articles', children: [
    { type: 'folder', name: 'drafts', path: '/articles/drafts', children: [
      { type: 'doc', name: 'free-speech-essay.md', path: '/articles/drafts/free-speech-essay.md' },
      { type: 'doc', name: 'housing-policy.md',    path: '/articles/drafts/housing-policy.md' },
    ]},
    { type: 'folder', name: 'published', path: '/articles/published', children: [
      { type: 'doc', name: 'on-tenant-organizing.md', path: '/articles/published/on-tenant-organizing.md' },
    ]},
  ]},
  { type: 'folder', name: 'speeches', path: '/speeches', children: [
    { type: 'folder', name: '2026', path: '/speeches/2026', children: [
      { type: 'doc', name: 'may-rally.md',     path: '/speeches/2026/may-rally.md' },
      { type: 'doc', name: 'q2-town-hall.md',  path: '/speeches/2026/q2-town-hall.md' },
    ]},
  ]},
];

const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

// Markdown → spoken text. Strip syntax markers; headings become sentence-
// ending fragments; fenced code blocks are dropped entirely.
function stripMarkdown(text) {
  return text
    .replace(/```[\s\S]*?```/g, '')           // fenced code blocks
    .replace(/`[^`\n]*`/g, '')                // inline code
    .replace(/^#{1,6}\s+(.+)$/gm, '$1.')      // headings → text + full stop
    .replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\n]+)_{1,3}/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')  // links → label only
    .replace(/^>\s*/gm, '')                   // blockquotes
    .replace(/^[-*+]\s+/gm, '')               // unordered lists
    .replace(/^\d+\.\s+/gm, '')               // ordered lists
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Sentence segmentation — conservative. A run left too long is better than a
// false mid-sentence split. Splits on .!? followed by space + capital letter,
// and on paragraph breaks. Uses a separator char to avoid regex lookbehind.
function segmentSentences(text) {
  if (!text.trim()) return [];
  const SEP = '';
  const out = [];
  for (const para of text.split(/\n\n+/)) {
    const t = para.trim();
    if (!t) continue;
    const marked = t.replace(/([.!?])\s+([A-Z"'])/g, `$1${SEP}$2`);
    for (const s of marked.split(SEP)) {
      const trimmed = s.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out.length ? out : [text.trim()];
}

const FileTree = {
  name: 'FileTree',
  props: {
    nodes:        { type: Array,  required: true },
    selectedPath: { type: String, default: null },
  },
  emits: ['select'],
  data() {
    return { expanded: new Set() };
  },
  methods: {
    isExpanded(path) { return this.expanded.has(path); },
    onFolderClick(node) {
      const next = new Set(this.expanded);
      if (next.has(node.path)) next.delete(node.path);
      else next.add(node.path);
      this.expanded = next;
    },
    onDocClick(node) { this.$emit('select', node); },
  },
  template: `
    <ul class="filetree">
      <li v-for="node in nodes" :key="node.path" class="filetree-node">
        <template v-if="node.type === 'folder'">
          <button class="filetree-row filetree-folder"
                  :aria-expanded="isExpanded(node.path)"
                  @click="onFolderClick(node)">
            <span class="filetree-caret">{{ isExpanded(node.path) ? '▾' : '▸' }}</span>
            <span class="filetree-name">{{ node.name }}</span>
          </button>
          <FileTree v-if="isExpanded(node.path) && node.children"
                    :nodes="node.children"
                    :selected-path="selectedPath"
                    @select="$emit('select', $event)" />
        </template>
        <button v-else
                class="filetree-row filetree-doc"
                :class="{ 'is-selected': node.path === selectedPath }"
                @click="onDocClick(node)">
          <span class="filetree-caret">·</span>
          <span class="filetree-name">{{ node.name }}</span>
        </button>
      </li>
    </ul>
  `,
};
FileTree.components = { FileTree };

function findNode(nodes, path) {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.children) {
      const f = findNode(n.children, path);
      if (f) return f;
    }
  }
  return null;
}

export const VoiceWidget = {
  name: 'VoiceWidget',
  components: { Widget, FileTree, LoudError },
  props: ['id', 'span', 'config', 'pinned', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'togglePin'],
  setup(props) {
    return { api: useVoiceApi(props.id) };
  },
  data() {
    const cfg = this.config || {};
    const doc = cfg.currentDocPath ? findNode(MOCK_TREE, cfg.currentDocPath) : null;
    return {
      tree: MOCK_TREE,
      mode: doc ? 'reader' : 'browser',
      currentDoc: doc,
      playState: 'idle',
      position: 0,
      seekSentence: 0,
      speed: typeof cfg.speed === 'number' ? cfg.speed : 1.0,
      pasteText: '',
      showPaste: false,
    };
  },
  async mounted() {
    const c = await this.api.load();
    if (c) {
      if (typeof c.speed === 'number') this.speed = c.speed;
      if (c.currentDocContent) {
        this.currentDoc = { type: 'paste', name: 'pasted text', path: null, content: c.currentDocContent };
        this.mode = 'reader';
      } else if (c.currentDocPath) {
        const doc = findNode(this.tree, c.currentDocPath);
        if (doc) { this.currentDoc = doc; this.mode = 'reader'; }
      }
    }
  },
  created() {
    this.tts = createMockTTS();
    this.tts.init();
    this._speech = null;
  },
  beforeUnmount() {
    if (this.tts) this.tts.dispose();
    this._speech = null;
  },
  computed: {
    playGlyph() { return this.playState === 'playing' ? '❚❚' : '▶'; },
    playLabel() {
      if (this.playState === 'playing') return 'pause';
      if (this.playState === 'paused')  return 'resume';
      return 'play';
    },
    rawText() {
      if (this.currentDoc?.type === 'paste') return this.currentDoc.content || '';
      // Phase 5: replace this branch with a Drive source adapter.
      // Shape: loadDocument(path: string): Promise<{ content: string }>
      // Add a `loading` data flag; await the call; set rawText from result.
      const name = this.currentDoc ? this.currentDoc.name : 'no document';
      return `Mock document: ${name}. This placeholder text stands in for real document content. In phase five, a Drive adapter replaces this branch. The adapter receives a file path and returns the markdown source. Each document loads asynchronously and feeds the same sentence pipeline.`;
    },
    processedText() {
      return stripMarkdown(this.rawText);
    },
    sentences() {
      return segmentSentences(this.processedText);
    },
    currentSentenceIndex() {
      const total = this.sentences.length;
      if (!total) return 0;
      const remaining = total - this.seekSentence;
      return this.seekSentence + Math.min(Math.floor(this.position * remaining), remaining - 1);
    },
  },
  watch: {
    currentSentenceIndex(idx) {
      if (this.playState === 'idle') return;
      this.$nextTick(() => {
        const list = this.$refs.sentenceList;
        if (!list) return;
        const el = list.children[idx];
        if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    },
  },
  methods: {
    onSelect(node) {
      this._cancelSpeech();
      this.currentDoc = node;
      this.mode = 'reader';
      this.playState = 'idle';
      this.position = 0;
      this.seekSentence = 0;
      this.persist();
    },
    loadPaste() {
      if (!this.pasteText.trim()) return;
      this._cancelSpeech();
      this.currentDoc = { type: 'paste', name: 'pasted text', path: null, content: this.pasteText };
      this.showPaste = false;
      this.mode = 'reader';
      this.playState = 'idle';
      this.position = 0;
      this.seekSentence = 0;
      this.persist();
    },
    backToBrowser() {
      this._cancelSpeech();
      this.mode = 'browser';
      this.playState = 'idle';
      this.position = 0;
      this.seekSentence = 0;
    },
    togglePlay() {
      if (this.playState === 'playing') { this._speech?.pause();  return; }
      if (this.playState === 'paused')  { this._speech?.resume(); return; }
      if (!this.sentences.length) return;
      this._startSpeech();
    },
    stop() {
      this._cancelSpeech();
      this.playState = 'idle';
      this.position = 0;
      this.seekSentence = 0;
    },
    seekToSentence(i) {
      this.seekSentence = i;
      this._cancelSpeech();
      this.position = 0;
      this._startSpeech();
    },
    cycleSpeed() {
      const i = SPEEDS.indexOf(this.speed);
      this.speed = SPEEDS[(i + 1) % SPEEDS.length];
      this.persist();
    },
    persist() {
      this.api.save({
        currentDocPath:    this.currentDoc?.type === 'paste' ? null : (this.currentDoc?.path ?? null),
        currentDocContent: this.currentDoc?.type === 'paste' ? this.currentDoc.content : null,
        speed: this.speed,
      });
    },
    _startSpeech() {
      const text = this.sentences.slice(this.seekSentence).join(' ');
      const speech = this.tts.synth(text || this.processedText, { speed: this.speed });
      this._speech = speech;
      speech.on('state', (s) => {
        if (s === 'playing')                         this.playState = 'playing';
        else if (s === 'paused')                     this.playState = 'paused';
        else if (s === 'ended' || s === 'cancelled') this.playState = 'idle';
      });
      speech.on('progress', ({ position }) => { this.position = position; });
      speech.on('end', () => { this.position = 0; this.seekSentence = 0; this._speech = null; });
      speech.on('error', (err) => {
        console.error('[voice] tts error', err);
        this.playState = 'idle';
        this._speech = null;
      });
    },
    _cancelSpeech() {
      if (this._speech) {
        this._speech.cancel();
        this._speech = null;
      }
    },
  },
  template: `
    <Widget :id="id" :span="span" :pinned="pinned" :col="col" :row="row"
            title="voice" kind="tts"
            @cycle="$emit('cycle')" @togglePin="$emit('togglePin')" @remove="$emit('remove')">

      <LoudError v-if="api.error" :title="api.error.title" :detail="api.error.detail" />

      <div v-if="mode === 'browser'" class="voice-browser">
        <div class="voice-browser-head dim mono">documents</div>
        <template v-if="!showPaste">
          <div class="voice-browser-tree">
            <FileTree :nodes="tree"
                      :selected-path="currentDoc && currentDoc.type !== 'paste' ? currentDoc.path : null"
                      @select="onSelect" />
          </div>
          <button class="btn-min voice-paste-toggle" @click="showPaste = true">paste text</button>
        </template>
        <template v-else>
          <textarea class="voice-paste-area" v-model="pasteText"
                    placeholder="paste or type markdown here…" />
          <div class="voice-paste-actions">
            <button class="btn-min" @click="showPaste = false">cancel</button>
            <button class="btn-min" @click="loadPaste" :disabled="!pasteText.trim()">read this</button>
          </div>
        </template>
      </div>

      <div v-else class="voice-reader">
        <button class="btn-min voice-back" @click="backToBrowser">← documents</button>
        <div class="voice-doc-name">{{ currentDoc ? currentDoc.name : '' }}</div>
        <div class="voice-progress" role="progressbar"
             :aria-valuenow="Math.round(position * 100)" aria-valuemin="0" aria-valuemax="100">
          <div class="voice-progress-fill" :style="{ width: (position * 100) + '%' }"></div>
        </div>
        <div class="voice-sentences" ref="sentenceList">
          <span v-for="(sent, i) in sentences" :key="i"
                class="voice-sentence"
                :class="{ 'is-current': playState !== 'idle' && i === currentSentenceIndex }"
                @click="seekToSentence(i)">{{ sent + ' ' }}</span>
        </div>
        <div class="voice-controls">
          <button class="btn-min voice-play" @click="togglePlay" :title="playLabel">
            <span class="mono">{{ playGlyph }}</span>
            <span>{{ playLabel }}</span>
          </button>
          <button class="btn-min voice-stop" @click="stop" :disabled="playState === 'idle'">stop</button>
          <button class="btn-min voice-speed" @click="cycleSpeed" title="playback speed">{{ speed }}×</button>
        </div>
      </div>

      <template #foot>
        <span class="dim mono">{{ mode }}</span>
        <span class="dim mono" v-if="mode === 'reader'">
          {{ playState !== 'idle' ? (currentSentenceIndex + 1) + '\/' + sentences.length : sentences.length + ' sentences' }}
        </span>
      </template>
    </Widget>
  `,
};
