/**
 * The id of the shell on screen, handed from one page to the next when the browser tab reloads.
 * It is stored only while no page is there, so a duplicated browser tab gets a shell of its own.
 */
const KEY = 'nara_kept_terminal_v1';

export function keepTerminalSession(place: string, sessionId: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify([place, sessionId]));
  } catch {
    // The next page opens a new shell.
  }
}

/** `place` is the thread tab, as the next page may show another one. */
export function takeTerminalSession(place: string): string | null {
  try {
    const [keptPlace, sessionId] = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as unknown[];
    if (keptPlace !== place || typeof sessionId !== 'string') return null;
    sessionStorage.removeItem(KEY);
    return sessionId;
  } catch {
    return null;
  }
}
