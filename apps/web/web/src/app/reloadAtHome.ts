import { openTerminals } from '../remoteTerminal/openTerminals';
import { formatNaraUrl, resolveDefaultHomeRoute } from '../router';

/**
 * Starts the page again at home for another account. `/` would open what this one last looked at,
 * and a terminal that still runs would be handed to the next page.
 */
export function reloadAtHome(): void {
  openTerminals.end(() => true);
  window.location.replace(formatNaraUrl(resolveDefaultHomeRoute(), window.location.search));
}
