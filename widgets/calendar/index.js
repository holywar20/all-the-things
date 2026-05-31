// widgets/calendar/index.js — tabbed multi-account Google Calendar agenda widget
// ───────────────────────────────────────────────────────────────────────────
// Each tab is one connected Google account (max 5). Each tab shows an agenda
// of upcoming events from visible calendars in that account. Calendar
// visibility is per-account, per-calendar, persisted. Calendar colors come
// from Google.
//
// CSP note: all Google API calls go through /api/calendar/* — the browser
// never talks to googleapis.com directly.
// ───────────────────────────────────────────────────────────────────────────

import { Widget }              from '../chrome.js';
import { useCalendarApi }      from './api.js';
import { startCredentialLink } from '../../auth/oauth.js';
import { LoudError, describeFailure } from '../../lib/errors.js';

export const MAX_ACCOUNTS = 5;

// ─── helpers ───────────────────────────────────────────────────────────────

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

function formatDate(isoOrDate) {
  // Accept ISO string or Date; return a lowercase day-header string.
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }).toLowerCase();
}

function formatTime(isoString) {
  // Returns HH:MM for a dateTime string; empty string for all-day.
  if (!isoString || isoString.length === 10) return '';  // date-only (YYYY-MM-DD)
  const d = new Date(isoString);
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

function dayKey(startStr) {
  // Return a YYYY-MM-DD key for grouping regardless of time zone.
  if (!startStr) return '';
  if (startStr.length === 10) return startStr;    // already YYYY-MM-DD
  const d = new Date(startStr);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localPart(email) {
  return email ? email.split('@')[0] : email;
}

// ─── component ─────────────────────────────────────────────────────────────

export const CalendarWidget = {
  name: 'CalendarWidget',
  components: { Widget, LoudError },
  props: ['id', 'span', 'config', 'pinned', 'col', 'row'],
  emits: ['cycle', 'configure', 'remove', 'togglePin'],

  setup(props) {
    return { api: useCalendarApi(props.id) };
  },

  data() {
    return {
      // persisted
      activeAccount:  (this.config && this.config.activeAccount) || null,
      calendarPrefs:  (this.config && this.config.calendarPrefs) ? { ...this.config.calendarPrefs } : {},

      // transient
      accounts:          [],    // [{ email, scopes, connectedAt }]
      calendarsByAccount: {},   // { [email]: Calendar[] }
      eventsByAccount:    {},   // { [email]: Event[] }

      loading:          false,
      loadingCalendars: false,
      loadingEvents:    false,
      error:            null,
      connectingAccount: false,
      settingsOpen:     false,
    };
  },

  async mounted() {
    const c = await this.api.load();
    if (c) {
      if (c.activeAccount !== undefined) this.activeAccount = c.activeAccount;
      if (c.calendarPrefs)               this.calendarPrefs = { ...c.calendarPrefs };
    }
    await this.fetchAccounts();
  },

  computed: {
    activeCalendars() {
      if (!this.activeAccount) return [];
      return this.calendarsByAccount[this.activeAccount] || [];
    },

    activeEvents() {
      if (!this.activeAccount) return [];
      return this.eventsByAccount[this.activeAccount] || [];
    },

    visibleCalendarIds() {
      if (!this.activeAccount) return new Set();
      const prefs = this.calendarPrefs[this.activeAccount] || {};
      return new Set(
        this.activeCalendars
          .filter(cal => {
            const p = prefs[cal.id];
            return p === undefined ? true : p.visible !== false;
          })
          .map(cal => cal.id)
      );
    },

    filteredEvents() {
      const ids = this.visibleCalendarIds;
      return this.activeEvents.filter(e => ids.has(e.calendarId));
    },

    groupedEvents() {
      // Returns [{ dateKey, dateLabel, events: [...sorted] }]
      const groups = {};
      for (const ev of this.filteredEvents) {
        const k = dayKey(ev.start);
        if (!groups[k]) groups[k] = { dateKey: k, dateLabel: formatDate(k + 'T00:00:00'), events: [] };
        groups[k].events.push(ev);
      }
      // Sort days ascending; within each day: all-day first, then by time.
      return Object.values(groups)
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey))
        .map(g => ({
          ...g,
          events: [...g.events].sort((a, b) => {
            if (a.allDay && !b.allDay) return -1;
            if (!a.allDay && b.allDay) return  1;
            return (a.start || '').localeCompare(b.start || '');
          }),
        }));
    },

    allCalendarsHidden() {
      if (!this.activeAccount || this.activeCalendars.length === 0) return false;
      const ids = this.visibleCalendarIds;
      return this.activeCalendars.length > 0 && ids.size === 0;
    },

    canAddAccount() {
      return this.accounts.length < MAX_ACCOUNTS;
    },

    footStatus() {
      const n = this.accounts.length;
      return `google · ${n} of ${MAX_ACCOUNTS} account${n === 1 ? '' : 's'}`;
    },
  },

  methods: {
    // ── account management ────────────────────────────────────────────────
    async fetchAccounts() {
      this.loading = true;
      this.error   = null;
      try {
        const res = await fetch('/api/credentials/google');
        if (!res.ok) {
          this.error = await describeFailure('list credentials', res);
          return;
        }
        const data = await res.json();
        this.accounts = data.accounts || [];

        // Validate activeAccount against fetched list.
        const emails = new Set(this.accounts.map(a => a.email));
        if (this.activeAccount && !emails.has(this.activeAccount)) {
          this.activeAccount = this.accounts.length ? this.accounts[0].email : null;
          this.persistConfig();
        } else if (!this.activeAccount && this.accounts.length) {
          this.activeAccount = this.accounts[0].email;
          this.persistConfig();
        }

        if (this.activeAccount) {
          await this.fetchCalendarsAndEvents(this.activeAccount);
        }
      } catch (e) {
        this.error = await describeFailure('list credentials', null, e);
      } finally {
        this.loading = false;
      }
    },

    async selectTab(email) {
      if (this.activeAccount === email) return;
      this.activeAccount = email;
      this.persistConfig();
      if (!this.calendarsByAccount[email]) {
        await this.fetchCalendarsAndEvents(email);
      }
    },

    async connectAccount() {
      this.connectingAccount = true;
      try {
        await startCredentialLink('google');
        // Page navigates away on success; the .then never resolves here.
      } catch (e) {
        this.error = e.message || String(e);
        this.connectingAccount = false;
      }
    },

    async disconnectAccount(email) {
      try {
        const res = await fetch(`/api/credentials/google/${encodeURIComponent(email)}`, {
          method: 'DELETE',
        });
        if (!res.ok) {
          this.error = await describeFailure(`disconnect ${email}`, res);
          return;
        }
        // Clean up local state.
        const cals = { ...this.calendarsByAccount };
        delete cals[email];
        this.calendarsByAccount = cals;
        const evs = { ...this.eventsByAccount };
        delete evs[email];
        this.eventsByAccount = evs;
        // Refetch accounts; fetchAccounts will reset activeAccount.
        await this.fetchAccounts();
      } catch (e) {
        this.error = await describeFailure(`disconnect ${email}`, null, e);
      }
    },

    // ── calendar + events ─────────────────────────────────────────────────
    async fetchCalendarsAndEvents(email) {
      this.loadingCalendars = true;
      this.loadingEvents    = true;
      this.error            = null;
      try {
        const cRes = await fetch(`/api/calendar/calendars?account=${encodeURIComponent(email)}`);
        if (!cRes.ok) {
          this.error = await describeFailure(`fetch calendars for ${email}`, cRes);
          return;
        }
        const cData = await cRes.json();
        this.calendarsByAccount = { ...this.calendarsByAccount, [email]: cData.calendars || [] };
        this.loadingCalendars   = false;

        // Fetch events for visible calendars.
        const allCals    = cData.calendars || [];
        const prefs      = this.calendarPrefs[email] || {};
        const calIds     = allCals
          .filter(cal => {
            const p = prefs[cal.id];
            return p === undefined ? true : p.visible !== false;
          })
          .map(cal => cal.id);

        if (calIds.length === 0) {
          this.eventsByAccount = { ...this.eventsByAccount, [email]: [] };
          return;
        }

        const from = startOfToday().toISOString();
        const to   = addDays(startOfToday(), 7).toISOString();
        const params = new URLSearchParams({
          account:     email,
          from,
          to,
          calendarIds: calIds.map(id => encodeURIComponent(id)).join(','),
        });
        const eRes = await fetch(`/api/calendar/events?${params}`);
        if (!eRes.ok) {
          this.error = await describeFailure(`fetch events for ${email}`, eRes);
          return;
        }
        const eData = await eRes.json();
        this.eventsByAccount = { ...this.eventsByAccount, [email]: eData.events || [] };
      } catch (e) {
        this.error = await describeFailure(`fetch calendar data for ${email}`, null, e);
      } finally {
        this.loadingCalendars = false;
        this.loadingEvents    = false;
      }
    },

    // ── visibility toggles ────────────────────────────────────────────────
    toggleCalendar(calId) {
      const email = this.activeAccount;
      if (!email) return;
      const prefs      = this.calendarPrefs[email] || {};
      const current    = prefs[calId];
      const wasVisible = current === undefined ? true : current.visible !== false;
      this.calendarPrefs = {
        ...this.calendarPrefs,
        [email]: {
          ...prefs,
          [calId]: { visible: !wasVisible },
        },
      };
      this.persistConfig();
    },

    isCalendarVisible(calId) {
      if (!this.activeAccount) return true;
      const prefs = this.calendarPrefs[this.activeAccount] || {};
      const p     = prefs[calId];
      return p === undefined ? true : p.visible !== false;
    },

    // ── settings panel ────────────────────────────────────────────────────
    toggleSettings() {
      this.settingsOpen = !this.settingsOpen;
    },

    // ── persistence ───────────────────────────────────────────────────────
    persistConfig() {
      this.api.save({
        activeAccount: this.activeAccount,
        calendarPrefs: this.calendarPrefs,
      });
    },

    // ── display helpers ───────────────────────────────────────────────────
    localPart,
    formatTime,
  },

  template: /* html */ `
    <Widget :id="id" :span="span" :pinned="pinned" :col="col" :row="row"
            title="agenda" kind="cal" :can-configure="accounts.length > 0"
            @cycle="$emit('cycle')" @togglePin="$emit('togglePin')" @remove="$emit('remove')"
            @configure="toggleSettings">

      <!-- ── persistence error (composable-owned) ───────────────────────── -->
      <LoudError v-if="api.error" :title="api.error.title" :detail="api.error.detail" />

      <!-- ── zero accounts: connect CTA ─────────────────────────────────── -->
      <div v-if="accounts.length === 0 && !loading" class="cal-empty">
        <div class="cal-empty-title">google calendar</div>
        <div class="cal-empty-sub dim mono">no accounts connected</div>
        <button class="btn-min cal-connect" :disabled="connectingAccount" @click="connectAccount">
          {{ connectingAccount ? 'redirecting…' : 'connect google account' }}
        </button>
        <LoudError v-if="error" :title="error.title" :detail="error.detail" />
      </div>

      <!-- ── loading spinner ────────────────────────────────────────────── -->
      <div v-else-if="loading" class="cal-empty">
        <div class="cal-loading dim mono">loading…</div>
      </div>

      <!-- ── main: tab strip + tab body ────────────────────────────────── -->
      <template v-else>
        <div class="cal-tabs">
          <div class="cal-tab-strip">
            <button
              v-for="acct in accounts"
              :key="acct.email"
              class="cal-tab"
              :class="{ 'cal-tab-active': acct.email === activeAccount }"
              @click="selectTab(acct.email)"
              :title="acct.email"
            >{{ localPart(acct.email) }}</button>
            <button
              v-if="canAddAccount"
              class="cal-tab cal-tab-add"
              :disabled="connectingAccount"
              @click="connectAccount"
              title="connect another account"
            >+</button>
          </div>

          <!-- ── tab body ───────────────────────────────────────────────── -->
          <div class="cal-tab-body">

            <!-- ── settings panel ──────────────────────────────────────── -->
            <template v-if="settingsOpen">
              <div class="cal-settings-head">
                <span class="mono dim">settings · {{ localPart(activeAccount) }}</span>
                <button class="cal-settings-done mono" @click="toggleSettings">done</button>
              </div>

              <div v-if="activeCalendars.length > 0" class="cal-settings-section">
                <div class="cal-settings-label mono dim">calendars</div>
                <div class="cal-settings-list">
                  <button
                    v-for="cal in activeCalendars"
                    :key="cal.id"
                    class="cal-settings-row"
                    :class="{ 'cal-settings-row-off': !isCalendarVisible(cal.id) }"
                    @click="toggleCalendar(cal.id)"
                  >
                    <span class="cal-settings-check mono">{{ isCalendarVisible(cal.id) ? '✓' : '·' }}</span>
                    <span class="cal-chip-swatch" :style="{ background: cal.backgroundColor }"></span>
                    <span class="cal-settings-name">{{ cal.summary }}</span>
                  </button>
                </div>
              </div>

              <div v-else-if="loadingCalendars" class="cal-loading dim mono">loading calendars…</div>
              <div v-else class="cal-empty-msg dim mono">no calendars in this account</div>

              <div class="cal-settings-section cal-settings-danger">
                <button class="cal-disconnect mono dim" @click="disconnectAccount(activeAccount)">
                  disconnect {{ localPart(activeAccount) }}
                </button>
              </div>
            </template>

            <!-- ── agenda (default) ────────────────────────────────────── -->
            <template v-else>
              <div v-if="loadingCalendars || loadingEvents" class="cal-loading dim mono">loading…</div>
              <LoudError v-else-if="error" :title="error.title" :detail="error.detail" />
              <div v-else-if="activeCalendars.length === 0" class="cal-empty-msg dim mono">
                no calendars in this account
              </div>
              <div v-else-if="allCalendarsHidden" class="cal-empty-msg dim mono">
                all calendars are hidden — open settings to enable one
              </div>
              <div v-else-if="groupedEvents.length === 0" class="cal-empty-msg dim mono">
                no events this week
              </div>
              <div v-else class="cal-agenda">
                <div v-for="group in groupedEvents" :key="group.dateKey" class="cal-day-group">
                  <div class="cal-day mono dim">{{ group.dateLabel }}</div>
                  <div class="cal-list">
                    <div
                      v-for="ev in group.events"
                      :key="ev.id"
                      class="cal-row"
                    >
                      <span class="cal-time mono">{{ ev.allDay ? 'all day' : formatTime(ev.start) }}</span>
                      <span class="cal-bar" :style="{ background: ev.calendarColor }"></span>
                      <span class="cal-label" :title="ev.summary">{{ ev.summary }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </template>

          </div>
        </div>
      </template>

      <template #foot>
        <span class="dim mono">{{ footStatus }}</span>
      </template>
    </Widget>
  `,
};
