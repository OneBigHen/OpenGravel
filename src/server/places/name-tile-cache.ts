/** The last tiles made, the least recently asked for dropped first. A new place file starts empty; a failure is never kept. */
export function createTileCache(size: number): (from: object, key: string, make: () => Uint8Array<ArrayBuffer> | null) => Uint8Array<ArrayBuffer> | null {
  let source: object | null = null;
  const kept = new Map<string, Uint8Array<ArrayBuffer>>();
  return (from, key, make) => {
    if (source !== from) { kept.clear(); source = from; }
    const made = kept.get(key) ?? make();
    if (made === null) return null;
    kept.delete(key);
    kept.set(key, made);
    if (kept.size > size) kept.delete(kept.keys().next().value!);
    return made;
  };
}
