import { useEffect, type RefObject } from 'react';
import type { LightboxImageTarget } from './helpers';

const IMAGE = '.nara-md-image-slot, .nara-msg-image-slot, .nara-bg-attach-image-btn';
const MESSAGE = '[data-transcript-key], [data-bot-group-msg-id]';

const shownImages = new WeakMap<Element, LightboxImageTarget>();

/** Lets the image viewer reach the image `ref` shows from the others of its message. */
export function useGalleryImage(ref: RefObject<Element | null>, target: LightboxImageTarget | null): void {
  useEffect(() => {
    const element = ref.current;
    if (!element || !target) return;
    shownImages.set(element, target);
    return () => {
      shownImages.delete(element);
    };
  });
}

/** `target` along with the other images of the message `element` is in, work steps included. */
export function withMessageGallery(element: Element | null, target: LightboxImageTarget): LightboxImageTarget {
  let message = element?.closest(MESSAGE) ?? null;
  for (let outer = message; outer; outer = outer.parentElement?.closest(MESSAGE) ?? null) message = outer;
  const gallery = new Map<string, LightboxImageTarget>();
  for (const node of message?.querySelectorAll(IMAGE) ?? []) {
    const image = node === element ? target : shownImages.get(node);
    const reachable = image && (image.previewUrl || image.isLocalPreview || image.executorOnline !== false);
    if (reachable && !gallery.has(image.url)) gallery.set(image.url, image);
  }
  return gallery.size > 1 && gallery.has(target.url) ? { ...target, gallery: [...gallery.values()] } : target;
}
