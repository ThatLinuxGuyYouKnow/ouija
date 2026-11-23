/**
 * Bounded memo for deterministic functions: the cached value must depend only on
 * the key. Least recently used entries are evicted first.
 */
export interface Memo<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
  readonly size: number;
}

export function boundedMemo<V>(max: number): Memo<V> {
  if (!Number.isInteger(max) || max < 1) throw new RangeError("max must be a positive integer");
  const m = new Map<string, V>();
  return {
    get(key) {
      if (!m.has(key)) return undefined;
      const v = m.get(key)!;
      m.delete(key);
      m.set(key, v);
      return v;
    },
    set(key, value) {
      m.delete(key);
      if (m.size >= max) m.delete(m.keys().next().value as string);
      m.set(key, value);
    },
    get size() {
      return m.size;
    },
  };
}
