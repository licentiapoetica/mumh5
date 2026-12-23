/**
 * The list with the first entry for each key. A keyed {#each} throws on a repeated key and takes
 * the whole component with it; device lists come from the browser and are not promised unique.
 */
export function uniqueBy<T>(list: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter(item => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
