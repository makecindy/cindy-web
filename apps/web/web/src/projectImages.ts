import {
  PROJECT_ICON_UPLOAD_LIMIT,
  type AutomaticProjectIcon,
} from '@cindy/maker-shared/project-alias-sync';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';

/** Icons a user uploaded are read from the device once each; only the latest few are kept. */
const MAX_IMAGES = 48;
const images = new Map<string, Promise<string | null>>();

/** The data URL of a project's uploaded icon; null when the device cannot give it. */
export function loadProjectImage(deviceId: string, dir: string, icon: string): Promise<string | null> {
  const key = `${deviceId}\u0000${dir}\u0000${icon}`;
  let pending = images.get(key);
  images.delete(key);
  if (!pending) {
    pending = api.getRunnerProjectIconImage(deviceId, dir).catch(() => {
      // A read that failed is asked again the next time the icon is shown.
      if (images.get(key) === pending) images.delete(key);
      return null;
    });
  }
  // Re-inserting keeps the map ordered by last use, so the oldest entry is the first key.
  images.set(key, pending);
  if (images.size > MAX_IMAGES) images.delete(images.keys().next().value!);
  return pending;
}

/** The device keeps what it found for longer; this only spares it the same question on every page. */
const AUTOMATIC_TTL_MS = 30 * 60_000;
/** Looking for an icon can take a device many seconds, so it is not asked for all at once. */
const MAX_LOOKUPS_PER_DEVICE = 2;
/** What is not shown at the moment is forgotten beyond this many projects, oldest first. */
const MAX_AUTOMATIC = 200;

export interface AutomaticIconState {
  /** What the device last answered. */
  found: AutomaticProjectIcon | null;
  /** Until it answered or failed to for the first time. */
  loading: boolean;
}
const NOT_ASKED: AutomaticIconState = { found: null, loading: true };
const NOT_WANTED: AutomaticIconState = { found: null, loading: false };

interface AutomaticEntry {
  until: number;
  /** How many icons on the page wait for it or show it. */
  users: number;
  state: AutomaticIconState;
  pending?: Promise<void>;
}
const automatic = new Map<string, AutomaticEntry>();
const listeners = new Set<() => void>();
let lookups = new Map<string, { running: number; waiting: Array<() => void> }>();

async function inLookupSlot(deviceId: string, run: () => Promise<void>): Promise<void> {
  const slot = lookups.get(deviceId) ?? { running: 0, waiting: [] };
  lookups.set(deviceId, slot);
  if (slot.running >= MAX_LOOKUPS_PER_DEVICE) await new Promise<void>((resolve) => slot.waiting.push(resolve));
  else slot.running += 1;
  try {
    await run();
  } finally {
    const next = slot.waiting.shift();
    if (next) next();
    else slot.running -= 1;
  }
}

function automaticEntry(key: string): AutomaticEntry {
  let entry = automatic.get(key);
  if (entry) return entry;
  for (const [other, { users }] of automatic) {
    if (automatic.size < MAX_AUTOMATIC) break;
    if (users === 0) automatic.delete(other);
  }
  entry = { until: 0, users: 0, state: NOT_ASKED };
  automatic.set(key, entry);
  return entry;
}

function lookUpAutomaticIcon(entry: AutomaticEntry, key: string, deviceId: string, dir: string): void {
  if (entry.until > Date.now()) return;
  entry.pending ??= inLookupSlot(deviceId, async () => {
    // While this waited, another account signed in, or the user left the project.
    if (automatic.get(key) !== entry || entry.users === 0) return;
    let { found } = entry.state;
    try {
      found = await api.getRunnerProjectAutoIcon(deviceId, dir);
      entry.until = Date.now() + AUTOMATIC_TTL_MS;
    } catch {
      // Asked again the next time the icon is shown; until then the last answer stands.
    }
    entry.state = { found, loading: false };
    for (const listener of [...listeners]) listener();
  }).finally(() => {
    entry.pending = undefined;
  });
}

function subscribeAutomaticIcons(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The icon a device finds for a project by itself: a logo in its files or on its website, or the
 * avatar of its GitHub account, which is a `candidate` the user has to choose. While the device is
 * offline, what it answered before stays.
 */
export function useAutomaticProjectIcon(
  deviceId: string,
  dir: string,
  wanted: boolean,
  online: boolean,
): AutomaticIconState {
  const key = `${deviceId}\u0000${dir}`;
  useEffect(() => {
    if (!wanted || !online) return;
    const entry = automaticEntry(key);
    entry.users += 1;
    lookUpAutomaticIcon(entry, key, deviceId, dir);
    return () => {
      entry.users -= 1;
    };
  }, [key, deviceId, dir, wanted, online]);
  return useSyncExternalStore(subscribeAutomaticIcons, () =>
    wanted ? (automatic.get(key)?.state ?? NOT_ASKED) : NOT_WANTED,
  );
}

/** Another account signed in: nothing read for the last one is kept. */
export function clearProjectImages(): void {
  images.clear();
  automatic.clear();
  lookups = new Map();
}

/** The limits Desktop sets for a picture it turns into an icon. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_PIXELS = 16_000_000;
const UPLOAD_SIZE = 256;

/** A chosen picture as the square data URL a device takes for an icon; rejects what it cannot use. */
export async function readProjectImageFile(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Unsupported picture');
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > MAX_UPLOAD_PIXELS) throw new Error('The picture is too large');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = UPLOAD_SIZE;
    const edge = Math.min(bitmap.width, bitmap.height);
    const [left, top] = [(bitmap.width - edge) / 2, (bitmap.height - edge) / 2];
    canvas.getContext('2d')!.drawImage(bitmap, left, top, edge, edge, 0, 0, UPLOAD_SIZE, UPLOAD_SIZE);
    const png = canvas.toDataURL('image/png');
    const image = png.length > PROJECT_ICON_UPLOAD_LIMIT ? canvas.toDataURL('image/jpeg', 0.85) : png;
    if (image.length > PROJECT_ICON_UPLOAD_LIMIT) throw new Error('The picture is too large');
    return image;
  } finally {
    bitmap.close();
  }
}
