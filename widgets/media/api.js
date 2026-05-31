// widgets/media/api.js — composable for media widget API persistence
import { ref, reactive } from 'vue';
import { describeFailure } from '../../lib/errors.js';

export function useMediaApi(instanceId) {
  const error = ref(null);
  let saveTimer = null;

  async function load() {
    try {
      const res = await fetch(`/api/widgets/media/${encodeURIComponent(instanceId)}`);
      if (!res.ok) {
        error.value = await describeFailure('load media', res);
        return null;
      }
      const data = await res.json();
      error.value = null;
      return data?.content ?? null;
    } catch (e) {
      error.value = await describeFailure('load media', null, e);
      return null;
    }
  }

  function save(content) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/widgets/media/${encodeURIComponent(instanceId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(content),
        });
        if (!res.ok) {
          error.value = await describeFailure('save media', res);
          return;
        }
        error.value = null;
      } catch (e) {
        error.value = await describeFailure('save media', null, e);
      }
    }, 250);
  }

  return reactive({ error, load, save });
}
