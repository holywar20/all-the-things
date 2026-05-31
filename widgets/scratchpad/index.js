// widgets/scratchpad/index.js — free-form text note with debounced persistence
import { Widget } from '../chrome.js';
import { useScratchpadApi } from './api.js';
import { LoudError } from '../../lib/errors.js';

export const ScratchpadWidget = {
  name: 'ScratchpadWidget',
  components: { Widget, LoudError },
  props: ['id', 'span', 'config', 'pinned', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'togglePin'],
  setup(props) {
    return { api: useScratchpadApi(props.id) };
  },
  data() {
    return {
      text: (this.config && typeof this.config.text === 'string') ? this.config.text : '',
      saving: false,
      saveTimer: null,
    };
  },
  async mounted() {
    const c = await this.api.load();
    if (c && typeof c.text === 'string') this.text = c.text;
  },
  watch: {
    text(v) {
      this.saving = true;
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        this.api.save({ text: v });
        this.saving = false;
      }, 250);
    },
  },
  unmounted() { clearTimeout(this.saveTimer); },
  computed: {
    chars() { return this.text.length; },
  },
  template: `
    <Widget :id="id" :span="span" :pinned="pinned" :col="col" :row="row" title="scratchpad" kind="nts"
            @cycle="$emit('cycle')" @togglePin="$emit('togglePin')" @remove="$emit('remove')">
      <LoudError v-if="api.error" :title="api.error.title" :detail="api.error.detail" />
      <textarea
        class="scratch-input"
        v-model="text"
        placeholder="anything you want to remember…"
        spellcheck="false"
      ></textarea>
      <template #foot>
        <span class="dim mono">{{ chars }} chars</span>
        <span class="dim mono">{{ saving ? 'saving…' : 'saved' }}</span>
      </template>
    </Widget>
  `,
};
