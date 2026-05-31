// tweaks.js — live-tweak panel for Vue 3
// ───────────────────────────────────────────────────────────────────────────
// What this file exports:
//   useTweaks(defaults)  — composable returning { state, set } where state is
//                          reactive and `set(key, value)` (or set({k:v,...}))
//                          updates state AND posts to the host for persistence.
//   TweaksPanel          — the panel shell. Listens for host activation messages,
//                          renders only when the toolbar toggle is on.
//   TweakSection         — header row inside the panel.
//   TweakSlider          — numeric range input with label + live value.
//   TweakRadio           — segmented pick from 2-3 options.
//   TweakToggle          — on/off pill.
//   TweakColor           — swatch picker.
//
// Host protocol (matches what the design tool expects):
//   - listen for {type:'__activate_edit_mode'} / {type:'__deactivate_edit_mode'}
//   - on mount, post {type:'__edit_mode_available'}
//   - on close, post {type:'__edit_mode_dismissed'}
//   - on value change, post {type:'__edit_mode_set_keys', edits:{...}}
// ───────────────────────────────────────────────────────────────────────────

import { reactive, ref, onMounted, onUnmounted } from 'vue';

// ─── composable ────────────────────────────────────────────────────────────
export function useTweaks(defaults) {
  const state = reactive({ ...defaults });

  function set(keyOrObj, value) {
    const edits = (typeof keyOrObj === 'object')
      ? keyOrObj
      : { [keyOrObj]: value };
    Object.assign(state, edits);
    try {
      window.parent.postMessage(
        { type: '__edit_mode_set_keys', edits },
        '*'
      );
    } catch (_) { /* not in a host frame */ }
  }

  return { state, set };
}

// ─── panel shell ───────────────────────────────────────────────────────────
export const TweaksPanel = {
  name: 'TweaksPanel',
  props: {
    title: { type: String, default: 'Tweaks' },
  },
  setup() {
    const open = ref(false);

    const handler = (e) => {
      if (!e || !e.data) return;
      if (e.data.type === '__activate_edit_mode')   open.value = true;
      if (e.data.type === '__deactivate_edit_mode') open.value = false;
    };

    onMounted(() => {
      window.addEventListener('message', handler);
      try { window.parent.postMessage({ type: '__edit_mode_available' }, '*'); }
      catch (_) {}
    });
    onUnmounted(() => window.removeEventListener('message', handler));

    function close() {
      open.value = false;
      try { window.parent.postMessage({ type: '__edit_mode_dismissed' }, '*'); }
      catch (_) {}
    }

    return { open, close };
  },
  template: /* html */ `
    <div v-if="open" class="twk-panel">
      <div class="twk-hd">
        <b>{{ title }}</b>
        <button class="twk-x" @click="close" aria-label="Close tweaks">×</button>
      </div>
      <div class="twk-body">
        <slot />
      </div>
    </div>
  `,
};

// ─── section header ────────────────────────────────────────────────────────
export const TweakSection = {
  name: 'TweakSection',
  props: { label: String },
  template: `<div class="twk-sect">{{ label }}</div>`,
};

// ─── slider ────────────────────────────────────────────────────────────────
export const TweakSlider = {
  name: 'TweakSlider',
  props: {
    label:    String,
    value:    { type: Number, required: true },
    min:      { type: Number, default: 0 },
    max:      { type: Number, default: 100 },
    step:     { type: Number, default: 1 },
    unit:     { type: String, default: '' },
  },
  emits: ['update:value'],
  template: `
    <div class="twk-row">
      <div class="twk-lbl">
        <span>{{ label }}</span>
        <span class="twk-val">{{ value }}{{ unit }}</span>
      </div>
      <input
        class="twk-slider"
        type="range"
        :min="min" :max="max" :step="step"
        :value="value"
        @input="$emit('update:value', Number($event.target.value))"
      />
    </div>
  `,
};

// ─── radio (segmented) ─────────────────────────────────────────────────────
export const TweakRadio = {
  name: 'TweakRadio',
  props: {
    label:   String,
    value:   { required: true },
    options: { type: Array, required: true },
  },
  emits: ['update:value'],
  template: `
    <div class="twk-row">
      <div class="twk-lbl"><span>{{ label }}</span></div>
      <div class="twk-radio">
        <button
          v-for="opt in options" :key="opt"
          :class="{ on: value === opt }"
          @click="$emit('update:value', opt)"
        >{{ opt }}</button>
      </div>
    </div>
  `,
};

// ─── toggle ────────────────────────────────────────────────────────────────
export const TweakToggle = {
  name: 'TweakToggle',
  props: {
    label: String,
    value: Boolean,
  },
  emits: ['update:value'],
  template: `
    <div class="twk-row" style="flex-direction: row; align-items: center; justify-content: space-between;">
      <span class="twk-lbl" style="flex: 1;"><span>{{ label }}</span></span>
      <button
        class="twk-toggle" :class="{ on: value }"
        @click="$emit('update:value', !value)"
        :aria-pressed="value"
      ></button>
    </div>
  `,
};

// ─── color swatch picker ───────────────────────────────────────────────────
export const TweakColor = {
  name: 'TweakColor',
  props: {
    label:   String,
    value:   String,
    options: { type: Array, required: true },
  },
  emits: ['update:value'],
  template: `
    <div class="twk-row">
      <div class="twk-lbl"><span>{{ label }}</span><span class="twk-val">{{ value }}</span></div>
      <div class="twk-swatches">
        <button
          v-for="c in options" :key="c"
          class="twk-swatch" :class="{ on: value === c }"
          :style="{ '--color': c }"
          @click="$emit('update:value', c)"
          :aria-label="c"
        ></button>
      </div>
    </div>
  `,
};

// ─── default export: easy registration ─────────────────────────────────────
export const tweakComponents = {
  TweaksPanel,
  TweakSection,
  TweakSlider,
  TweakRadio,
  TweakToggle,
  TweakColor,
};
