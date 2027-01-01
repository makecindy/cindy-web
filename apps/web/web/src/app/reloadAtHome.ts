import { formatNaraUrl, resolveDefaultHomeRoute } from '../router';

/** Starts the page again at home. `/` would open what the account last looked at. */
export function reloadAtHome(): void {
  window.location.replace(formatNaraUrl(resolveDefaultHomeRoute(), window.location.search));
}
