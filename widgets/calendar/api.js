// widgets/calendar/api.js — composable for calendar widget API persistence
import { ref, reactive } from 'vue';
import { describeFailure } from '../../lib/errors.js';

export function useCalendarApi(instanceId) {
  const error = ref(null);
  let saveTimer = null;

  async function load() {
    try {
      const res = await fetch(`/api/widgets/calendar/${encodeURIComponent(instanceId)}`);
      if (!res.ok) {
        error.value = await describeFailure('load calendar', res);
        return null;
      }
      const data = await res.json();
      error.value = null;
      return data?.content ?? null;
    } catch (e) {
      error.value = await describeFailure('load calendar', null, e);
      return null;
    }
  }

  function save(content) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/widgets/calendar/${encodeURIComponent(instanceId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(content),
        });
        if (!res.ok) {
          error.value = await describeFailure('save calendar', res);
          return;
        }
        error.value = null;
      } catch (e) {
        error.value = await describeFailure('save calendar', null, e);
      }
    }, 250);
  }

  return reactive({ error, load, save });
}
