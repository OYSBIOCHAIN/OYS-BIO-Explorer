import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';

export function useLoad(loader) {
  const route = useRoute();
  const data = ref(null);
  const error = ref(null);
  const loading = ref(true);
  let seq = 0;

  async function load(quiet = false) {
    const mine = ++seq;
    if (!quiet) loading.value = true;
    try {
      const d = await loader(route);
      if (mine !== seq) return;
      data.value = d;
      error.value = null;
    } catch (e) {
      if (mine !== seq) return;
      if (!quiet) error.value = e.message || String(e);
    } finally {
      if (mine === seq) loading.value = false;
    }
  }

  watch(() => route.fullPath, () => load(), { immediate: true });
  return { data, error, loading, reload: () => load(true) };
}
