/**
 * The id of the shell on screen, handed from one page to the next when the browser tab reloads.
 * It is stored only while no page is there, so a duplicated browser tab gets a shell of its own.
 */
const KEY = 'nara_kept_terminal_v1';

/** The thread tab and its shell, until the tab is shown. */
let kept: [place: string, sessionId: string] | null = null;

/** Call it once, when the page starts. */
export function loadKeptTerminal(): void {
  kept = null;
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    sessionStorage.removeItem(KEY);
    if (!Array.isArray(stored)) return;
    const [place, sessionId] = stored as unknown[];
    if (typeof place === 'string' && typeof sessionId === 'string') kept = [place, sessionId];
  } catch {
    // The terminal opens a new shell.
  }
}

export function takeTerminalSession(place: string): string | null {
  if (kept?.[0] !== place) return null;
  const [, sessionId] = kept;
  kept = null;
  return sessionId;
}

/** For the next page, while this one is being left. */
export function keepTerminalSession(place: string, sessionId: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify([place, sessionId]));
  } catch {
    // The next page opens a new shell.
  }
}

/** The browser brought the page back that had left the shell. */
export function unkeepTerminalSession(): void {
  sessionStorage.removeItem(KEY);
}
