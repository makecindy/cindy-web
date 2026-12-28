import {
  isEditableElement,
  isMobileKeyboardOpen,
  isMobileKeyboardSend,
} from './responsive';

export const POST_SEND_PIN_SETTLE_MS = 300;
export const POST_SEND_PIN_MAX_MS = 800;

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const GESTURE_EVENTS = ['pointerdown', 'touchstart', 'wheel'] as const;

export interface PostSendBottomPin {
  /**
   * Keeps calling `repin` while the software keyboard closes after a send, until the layout has
   * been quiet for `POST_SEND_PIN_SETTLE_MS` or `POST_SEND_PIN_MAX_MS` has passed. Any gesture on
   * `el` ends it at once. Returns false, doing nothing, when no software keyboard is involved.
   */
  arm: (el: HTMLElement, repin: () => void) => boolean;
  isActive: () => boolean;
  cancel: () => void;
}

export function createPostSendBottomPin(): PostSendBottomPin {
  let release: (() => void) | null = null;
  const cancel = () => release?.();

  const arm = (el: HTMLElement, repin: () => void): boolean => {
    cancel();
    if (!isMobileKeyboardSend()) return false;
    const doc = el.ownerDocument;
    const vv = window.visualViewport;
    const startedAt = Date.now();
    let changedAt = startedAt;
    let layout = '';
    let rafId = 0;

    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key) && !isEditableElement(event.target as Element | null)) end();
    };
    const end = () => {
      if (release !== end) return;
      release = null;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      vv?.removeEventListener('resize', repin);
      vv?.removeEventListener('scroll', repin);
      for (const type of GESTURE_EVENTS) el.removeEventListener(type, end, true);
      doc.removeEventListener('keydown', onKeyDown, true);
    };
    const finish = () => {
      repin();
      end();
    };
    const tick = () => {
      if (release !== end) return;
      if (!el.isConnected) {
        end();
        return;
      }
      const now = Date.now();
      const keyboardOpen = isMobileKeyboardOpen();
      const nextLayout = `${el.clientHeight}:${vv?.height}:${vv?.offsetTop}:${keyboardOpen}`;
      if (nextLayout !== layout) {
        layout = nextLayout;
        changedAt = now;
      }
      if (!keyboardOpen && now - changedAt >= POST_SEND_PIN_SETTLE_MS) {
        finish();
        return;
      }
      repin();
      if (release === end) rafId = window.requestAnimationFrame(tick);
    };

    release = end;
    const timerId = window.setTimeout(finish, POST_SEND_PIN_MAX_MS);
    vv?.addEventListener('resize', repin);
    vv?.addEventListener('scroll', repin);
    for (const type of GESTURE_EVENTS) {
      el.addEventListener(type, end, { capture: true, passive: true });
    }
    doc.addEventListener('keydown', onKeyDown, true);
    rafId = window.requestAnimationFrame(tick);
    return true;
  };

  return { arm, isActive: () => release !== null, cancel };
}
