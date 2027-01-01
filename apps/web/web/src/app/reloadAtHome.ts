/** Starts the page again at its first view; the demo stays the demo. */
export function reloadAtHome(): void {
  const demo = new URLSearchParams(window.location.search).get('demo');
  window.location.replace(demo === null ? '/' : `/?demo=${encodeURIComponent(demo)}`);
}
