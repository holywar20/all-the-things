// auth/wall.js — auth wall component
// ───────────────────────────────────────────────────────────────────────────
// Shown when no identity is present. Minimal "continue with google"
// button matching the dashboard's visual language — no logo, no branding.
// Styles live in styles/styles.css under `.auth-wall*`.
// ───────────────────────────────────────────────────────────────────────────

import { login, authError } from './state.js';
import { LoudError }        from '../lib/errors.js';

export const AuthWall = {
  name: 'AuthWall',
  components: { LoudError },
  setup() {
    return { login, authError };
  },
  template: /* html */ `
    <div class="auth-wall">
      <div class="auth-wall-inner">
        <div class="auth-wall-brand">all the things</div>
        <button class="auth-wall-btn mono" @click="login">
          continue with google
        </button>
        <LoudError v-if="authError" title="authentication failed" :detail="authError" />
        <div class="auth-wall-foot mono dim">single-user · allowlisted accounts only</div>
      </div>
    </div>
  `,
};
