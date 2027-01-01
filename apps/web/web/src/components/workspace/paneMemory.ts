import { registerAccountCacheReset } from '../../accountCacheReset';

const DEFAULT_MAX_PANE_MEMORY = 64;

export interface PaneMemoryStore<T> {
  subscribeReset: (listener: () => void) => () => void;
  getResetEpoch: () => number;
  read: (key: string) => Readonly<T>;
  write: (key: string) => T;
  clear: () => void;
}

export function createPaneMemoryStore<T>(
  createEntry: () => T,
  maxEntries = DEFAULT_MAX_PANE_MEMORY,
): PaneMemoryStore<T> {
  const defaultEntry: Readonly<T> = createEntry();
  const entries = new Map<string, T>();
  const resetListeners = new Set<() => void>();
  let resetEpoch = 0;

  const clear = (): void => {
    resetEpoch += 1;
    entries.clear();
    for (const listener of [...resetListeners]) listener();
  };

  registerAccountCacheReset(clear);

  return {
    subscribeReset(listener: () => void): () => void {
      resetListeners.add(listener);
      return () => {
        resetListeners.delete(listener);
      };
    },
    getResetEpoch(): number {
      return resetEpoch;
    },
    read(key: string): Readonly<T> {
      return entries.get(key) ?? defaultEntry;
    },
    write(key: string): T {
      const existing = entries.get(key);
      if (existing) {
        entries.delete(key);
        entries.set(key, existing);
        return existing;
      }
      const entry = createEntry();
      entries.set(key, entry);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return entry;
    },
    clear,
  };
}
