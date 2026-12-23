/**
 * A small in-memory saved copy for slow or flaky providers. Fresh copies are
 * answered as they are; older ones are answered at once while a new one is
 * fetched behind the rider; askers for the same thing share one fetch; a failed
 * fetch never replaces a good copy.
 */

export interface SavedCopy<T> {
  readonly value: T;
  readonly savedAt: number;
  readonly fresh: boolean;
}

export function createSavedCopies<T>(options: {
  readonly freshMs: number;
  readonly staleMs: number;
  readonly maxEntries: number;
}) {
  const entries = new Map<string, { readonly value: T; readonly savedAt: number; readonly freshMs: number }>();
  const loading = new Map<string, Promise<T>>();

  function refresh(key: string, now: () => number, load: () => Promise<T>, freshMs: (value: T) => number): Promise<T> {
    const running = loading.get(key);
    if (running !== undefined) return running;
    const started = load().then((value) => {
      entries.delete(key);
      entries.set(key, { value, savedAt: now(), freshMs: freshMs(value) });
      while (entries.size > options.maxEntries) entries.delete(entries.keys().next().value!);
      return value;
    }).finally(() => loading.delete(key));
    loading.set(key, started);
    return started;
  }

  return {
    async get(
      key: string,
      now: () => number,
      load: () => Promise<T>,
      /** A partial answer can ask to be checked again sooner. */
      freshMs: (value: T) => number = () => options.freshMs,
    ): Promise<SavedCopy<T>> {
      const hit = entries.get(key);
      const age = hit === undefined ? Number.POSITIVE_INFINITY : now() - hit.savedAt;
      if (hit !== undefined && age < hit.freshMs) return { value: hit.value, savedAt: hit.savedAt, fresh: true };
      if (hit !== undefined && age < options.staleMs) {
        refresh(key, now, load, freshMs).catch(() => undefined);
        return { value: hit.value, savedAt: hit.savedAt, fresh: false };
      }
      const value = await refresh(key, now, load, freshMs);
      return { value, savedAt: now(), fresh: true };
    },
    clear(): void {
      entries.clear();
      loading.clear();
    },
  };
}
