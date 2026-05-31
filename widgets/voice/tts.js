// widgets/voice/tts.js — TTS service interface + mock implementation
// ───────────────────────────────────────────────────────────────────────────
// Model-agnostic surface the voice widget calls to synthesize speech. Real
// backends (Piper sidecar, Kokoro in-browser, XTTS, ...) land in Phase 5; the
// mock here satisfies the interface so the widget runs end-to-end without a
// model loaded, exercising the same lifecycle and event surface.
//
// Lifecycle:
//   create → init() → ready === true → synth(...) → dispose()
//
// synth() returns a Speech handle — a per-request event source with playback
// control. A service may have at most one active Speech at a time (matches
// single-cell playback UX); a new synth implicitly cancels the prior one.
//
// ── TTSService ─────────────────────────────────────────────────────────────
//   init(opts?): Promise<void>           bring up the service (load model)
//   ready: boolean                       getter — operational?
//   synth(text, opts?): Speech           start synthesis; returns a handle
//   dispose(): void                      tear down
//
//   opts (synth): { speed?: number, voice?: string }
//
// ── Speech ─────────────────────────────────────────────────────────────────
//   state: 'pending' | 'playing' | 'paused' | 'ended' | 'cancelled' | 'error'
//   position: number                     0..1 progress through the text
//   sentenceIndex: number | null         current sentence (null until Phase 4)
//   pause(): void
//   resume(): void
//   cancel(): void
//   on(event, fn): UnsubscribeFn
//     'state'    — newState
//     'progress' — { position, sentenceIndex }
//     'end'      — (no payload) natural completion
//     'error'    — err
//
// Implementations MUST emit 'state' on every state transition and 'end' once
// when reaching 'ended' naturally. 'progress' SHOULD fire at >= 10Hz while
// playing. Listeners are detached after 'ended' or 'cancelled'.
// ───────────────────────────────────────────────────────────────────────────

const MOCK_WORDS_PER_SECOND = 3;
const MOCK_TICK_MS = 100;

function estimateDurationMs(text, speed) {
  const words = Math.max(1, text.trim().split(/\s+/).length);
  return Math.round((words / MOCK_WORDS_PER_SECOND) * 1000 / (speed || 1));
}

function createBus() {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of set) {
        try { fn(payload); } catch (err) { console.error('[tts] listener threw', err); }
      }
    },
    clear() { listeners.clear(); },
  };
}

function createMockSpeech(text, opts) {
  const speed = opts?.speed || 1.0;
  const totalMs = estimateDurationMs(text, speed);
  const bus = createBus();
  let timer = null;
  let elapsedMs = 0;
  let lastTickAt = 0;

  const handle = {
    state: 'pending',
    position: 0,
    sentenceIndex: null,
    pause() {
      if (handle.state !== 'playing') return;
      stopTimer();
      setState('paused');
    },
    resume() {
      if (handle.state !== 'paused') return;
      startTimer();
      setState('playing');
    },
    cancel() {
      if (handle.state === 'ended' || handle.state === 'cancelled') return;
      stopTimer();
      setState('cancelled');
      bus.clear();
    },
    on: bus.on,
  };

  function setState(next) {
    handle.state = next;
    bus.emit('state', next);
  }

  function startTimer() {
    if (timer) return;
    lastTickAt = performance.now();
    timer = setInterval(tick, MOCK_TICK_MS);
  }

  function stopTimer() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function tick() {
    const now = performance.now();
    elapsedMs += now - lastTickAt;
    lastTickAt = now;
    handle.position = Math.min(1, elapsedMs / totalMs);
    bus.emit('progress', { position: handle.position, sentenceIndex: null });
    if (handle.position >= 1) finish();
  }

  function finish() {
    stopTimer();
    handle.position = 1;
    setState('ended');
    bus.emit('end');
    bus.clear();
  }

  queueMicrotask(() => {
    if (handle.state === 'pending') {
      startTimer();
      setState('playing');
    }
  });

  return handle;
}

export function createMockTTS() {
  let active = null;
  let ready = false;

  return {
    get ready() { return ready; },
    async init() {
      // Simulate model load — real impls fetch weights, warm up GPU, etc.
      await new Promise(r => setTimeout(r, 10));
      ready = true;
    },
    synth(text, opts) {
      if (active && active.state !== 'ended' && active.state !== 'cancelled') {
        active.cancel();
      }
      active = createMockSpeech(text || '', opts);
      return active;
    },
    dispose() {
      if (active) active.cancel();
      active = null;
      ready = false;
    },
  };
}
