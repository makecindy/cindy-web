// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMobileViewportLock } from './responsive';
import {
  POST_SEND_PIN_MAX_MS,
  POST_SEND_PIN_SETTLE_MS,
  createPostSendBottomPin,
  type PostSendBottomPin,
} from './postSendBottomPin';

const KEYBOARD_ATTR = 'data-nara-mobile-keyboard';

describe('createPostSendBottomPin', () => {
  let el: HTMLDivElement;
  let pin: PostSendBottomPin;
  let height: number;
  let repin: ReturnType<typeof vi.fn<() => void>>;

  const setKeyboard = (state: 'open' | 'closed') =>
    document.documentElement.setAttribute(KEYBOARD_ATTR, state);

  beforeEach(() => {
    vi.useFakeTimers();
    height = 307;
    el = document.createElement('div');
    Object.defineProperty(el, 'clientHeight', { get: () => height });
    document.body.appendChild(el);
    pin = createPostSendBottomPin();
    repin = vi.fn<() => void>();
    setKeyboard('open');
  });

  afterEach(() => {
    pin.cancel();
    el.remove();
    document.documentElement.removeAttribute(KEYBOARD_ATTR);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('stays off without a software keyboard, including a focused desktop composer', () => {
    setKeyboard('closed');
    const textarea = document.createElement('textarea');
    el.appendChild(textarea);
    textarea.focus();
    expect(pin.arm(el, repin)).toBe(false);
    expect(pin.isActive()).toBe(false);
    vi.advanceTimersByTime(POST_SEND_PIN_MAX_MS);
    expect(repin).not.toHaveBeenCalled();
  });

  it('arms on a touch device with a focused composer even when no height loss is reported', () => {
    setKeyboard('closed');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(pin.arm(el, repin)).toBe(false);
    const textarea = document.createElement('textarea');
    el.appendChild(textarea);
    textarea.focus();
    expect(pin.arm(el, repin)).toBe(true);
  });

  it('arms when a touch composer was blurred just before the send so the IME could commit', () => {
    setKeyboard('closed');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('scrollTo', () => undefined);
    const uninstall = installMobileViewportLock();
    vi.advanceTimersByTime(1_000);
    const textarea = document.createElement('textarea');
    el.appendChild(textarea);
    textarea.focus();
    textarea.blur();
    vi.advanceTimersByTime(150);
    expect(pin.arm(el, repin)).toBe(true);
    pin.cancel();
    vi.advanceTimersByTime(1_000);
    expect(pin.arm(el, repin)).toBe(false);
    uninstall();
  });

  it('keeps repinning until the closed keyboard has settled', () => {
    expect(pin.arm(el, repin)).toBe(true);
    vi.advanceTimersByTime(200);
    height = 701;
    setKeyboard('closed');
    vi.advanceTimersByTime(POST_SEND_PIN_SETTLE_MS - 20);
    expect(pin.isActive()).toBe(true);
    expect(repin.mock.calls.length).toBeGreaterThan(10);
    vi.advanceTimersByTime(60);
    expect(pin.isActive()).toBe(false);
    const calls = repin.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(repin).toHaveBeenCalledTimes(calls);
  });

  it('gives up after the time limit while the keyboard stays open', () => {
    pin.arm(el, repin);
    vi.advanceTimersByTime(POST_SEND_PIN_MAX_MS - 20);
    expect(pin.isActive()).toBe(true);
    vi.advanceTimersByTime(40);
    expect(pin.isActive()).toBe(false);
  });

  it.each(['pointerdown', 'touchstart', 'wheel'])('ends on %s inside the transcript', (type) => {
    pin.arm(el, repin);
    el.dispatchEvent(new Event(type, { bubbles: true }));
    expect(pin.isActive()).toBe(false);
    vi.advanceTimersByTime(POST_SEND_PIN_MAX_MS);
    expect(repin).not.toHaveBeenCalled();
  });

  it('ends on scroll keys but not on typing in the composer', () => {
    pin.arm(el, repin);
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(pin.isActive()).toBe(true);
    textarea.remove();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    expect(pin.isActive()).toBe(false);
  });
});
