/** Short-lived `sessionStorage` handoff from one page instance to the next on reload or UI swap. */
export function takePageHandoff<T>(key: string, parse: (raw: unknown) => T[]): T[] {
  try {
    const stored = sessionStorage.getItem(key);
    if (stored === null) return [];
    sessionStorage.removeItem(key);
    return parse(JSON.parse(stored) as unknown);
  } catch {
    return [];
  }
}

export function savePageHandoff(key: string, items: readonly unknown[]): void {
  try {
    if (items.length > 0) sessionStorage.setItem(key, JSON.stringify(items));
    else sessionStorage.removeItem(key);
  } catch {
    // Storage may be unavailable or full; the next page starts fresh.
  }
}

export function clearPageHandoff(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}
