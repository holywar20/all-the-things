// widgets/voice/api.js — composable for voice widget API persistence
import { ref, reactive } from 'vue';
import { describeFailure } from '../../lib/errors.js';

export function useVoiceApi(instanceId) {
  const error = ref(null);
  let saveTimer = null;

  async function load() {
    try {
      const res = await fetch(`/api/widgets/voice/${encodeURIComponent(instanceId)}`);
      if (!res.ok) {
        error.value = await describeFailure('load voice', res);
        return null;
      }
      const data = await res.json();
      error.value = null;
      return data?.content ?? null;
    } catch (e) {
      error.value = await describeFailure('load voice', null, e);
      return null;
    }
  }

  function save(content) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/widgets/voice/${encodeURIComponent(instanceId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(content),
        });
        if (!res.ok) {
          error.value = await describeFailure('save voice', res);
          return;
        }
        error.value = null;
      } catch (e) {
        error.value = await describeFailure('save voice', null, e);
      }
    }, 250);
  }

  return reactive({ error, load, save });
}
