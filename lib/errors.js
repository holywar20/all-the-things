// lib/errors.js — shared error display + extraction
// ───────────────────────────────────────────────────────────────────────────
// Project convention: when a user-visible operation fails, render a
// <LoudError> with the raw upstream detail. No quiet inline messages, no
// best-guess summaries — show the user what actually broke so they (and we)
// can act on it. This is a personal app; visibility beats polish.
//
// Two exports:
//
//   readErrorBody(res)
//     Async. Given a Response that is !res.ok, returns a useful string
//     formed from { error, detail } if the body is JSON, otherwise the raw
//     text. Safe to call without checking res.ok — but typically you'd
//     call it only on the failure branch.
//
//   LoudError component
//     Props: { title: string (required), detail: string (optional) }
//     Renders a high-contrast block with the title prominent and the
//     detail in a scrollable <pre>. Styling lives under `.err-loud*` in
//     styles/styles.css.
//
// Use everywhere user-facing errors surface: widget load failures, auth
// failures, the API-unreachable banner. If you're tempted to render a
// tasteful "something went wrong" — don't. Render the truth.
// ───────────────────────────────────────────────────────────────────────────

export async function readErrorBody(res) {
  // Clone so the caller can still consume the body if they want to.
  let clone;
  try { clone = res.clone(); } catch { clone = res; }
  try {
    const body = await clone.json();
    if (body && typeof body === 'object') {
      const parts = [];
      if (body.error)  parts.push(String(body.error));
      if (body.detail) parts.push(String(body.detail));
      return parts.length ? parts.join('\n\n') : JSON.stringify(body, null, 2);
    }
    return String(body);
  } catch {
    try { return await clone.text(); }
    catch { return ''; }
  }
}

// Format a Response failure + an optional caught Error into one string.
// title  → first line: `<verb> failed: HTTP <status>`
// detail → body of the response if readable, else the Error.message
export async function describeFailure(verb, res, err) {
  if (res) {
    const detail = await readErrorBody(res);
    return {
      title:  `${verb} failed: HTTP ${res.status}`,
      detail: detail || (err && err.message) || '',
    };
  }
  return {
    title:  `${verb} failed`,
    detail: (err && (err.stack || err.message)) || String(err || ''),
  };
}

export const LoudError = {
  name: 'LoudError',
  props: {
    title:  { type: String, required: true },
    detail: { type: String, default: '' },
  },
  data() { return { copied: false, copyTimer: null }; },
  computed: {
    copyPayload() {
      return this.detail ? `${this.title}\n\n${this.detail}` : this.title;
    },
  },
  methods: {
    async copy() {
      try {
        await navigator.clipboard.writeText(this.copyPayload);
        this.copied = true;
        clearTimeout(this.copyTimer);
        this.copyTimer = setTimeout(() => { this.copied = false; }, 1500);
      } catch {
        // Clipboard refused (no focus, no permission) — fall back to a
        // hidden textarea + execCommand so AI-paste workflow still works.
        const ta = document.createElement('textarea');
        ta.value = this.copyPayload;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); this.copied = true; }
        catch { /* give up silently — the error is already visible */ }
        document.body.removeChild(ta);
        clearTimeout(this.copyTimer);
        this.copyTimer = setTimeout(() => { this.copied = false; }, 1500);
      }
    },
  },
  beforeUnmount() { clearTimeout(this.copyTimer); },
  template: /* html */ `
    <div class="err-loud" role="alert">
      <div class="err-loud-head">
        <div class="err-loud-title">{{ title }}</div>
        <button type="button" class="err-loud-copy mono" @click="copy" :title="copied ? 'copied' : 'copy to clipboard'">
          {{ copied ? 'copied' : 'copy' }}
        </button>
      </div>
      <pre v-if="detail" class="err-loud-detail">{{ detail }}</pre>
    </div>
  `,
};
