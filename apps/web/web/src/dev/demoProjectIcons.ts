import type { AutomaticProjectIcon } from '@cindy/maker-shared/project-alias-sync';

const LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAMAAACdt4HsAAAACVBMVEUYWtv/////ujpvQnDEAAAAmUlEQVR42u2WOw6AQAhEF+5/aBMLi/0g8IixYOqZFxMXmDFarb9LHrF0iiEbwXgEIYIIYorm3wkikLD1BgAnp5dg2HwEy+QB2B4HAQ1PQX4D0FthwJR3E5YPUI0RznknYQKoRgkNqAfkf2P6IeGnXDdM6XEuXAjZlYaXKl/r+LDw08aPKz7vvGDwilNQsnjNKyiaBVW31fpUFyJyBDG4zi8VAAAAAElFTkSuQmCC';
const AVATAR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAMAAACdt4HsAAAACVBMVEUuOErwvpbeY1D/4bKwAAAAcklEQVR42u3UMQqAMBAF0fy5/6EFCyuJmBFWZaf/r0p2jK7rvlD23HrdSJyQOCFxQuKERArlQCKFBh4AfvCQ/Gfy39kfFH/S/FH1Z/0FceTWSwYnyfkdApTANLu/FkAKFgAngBQsAFKwAEihHAApNFAGbFg6CGlPKB6aAAAAAElFTkSuQmCC';

/** What a device finds for a project by itself: a logo in its files, an avatar to offer, or nothing. */
export function demoAutomaticProjectIcon(dir: string): AutomaticProjectIcon {
  if (dir.endsWith('/runcindy-docs')) return { image: LOGO, source: 'public/logo.png', kind: 'local', candidate: false };
  if (dir.endsWith('/cindy')) {
    return { image: AVATAR, source: 'https://github.com/example', kind: 'github', candidate: true };
  }
  return { image: null, source: '', kind: 'none', candidate: false };
}
