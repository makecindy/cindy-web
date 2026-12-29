// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LAYOUT_SHIFT_MS,
  USER_SCROLL_MS,
  createScrollIntent,
  onTouchRelease,
  revealForReader,
  type ScrollIntent,
} from './scrollIntent';

describe('createScrollIntent', () => {
  let el: HTMLDivElement;
  let composer: HTMLTextAreaElement;
  let intent: ScrollIntent;
  let detach: () => void;

  const setTouchPoints = (value: number) =>
    Object.defineProperty(navigator, 'maxTouchPoints', { value, configurable: true });
  const touch = (type: string, clientY: number) =>
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: [{ clientY }] }));

  beforeEach(() => {
    vi.useFakeTimers();
    setTouchPoints(5);
    el = document.createElement('div');
    composer = document.createElement('textarea');
    document.body.append(el, composer);
    intent = createScrollIntent();
    detach = intent.attach(el);
  });

  afterEach(() => {
    detach();
    el.remove();
    composer.remove();
    delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
    vi.useRealTimers();
  });

  it('claims nothing until something happens', () => {
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.isLayoutShift()).toBe(false);
    expect(intent.mayHaveOpened()).toBe(false);
  });

  it('counts wheel, touch drags, held mouse buttons, scroll keys and tabbing as the reader', () => {
    const expectUser = (act: () => void) => {
      vi.advanceTimersByTime(USER_SCROLL_MS);
      expect(intent.isUserScroll()).toBe(false);
      act();
      expect(intent.isUserScroll()).toBe(true);
    };
    expectUser(() => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 })));
    expectUser(() => {
      touch('touchstart', 100);
      touch('touchmove', 110);
    });
    expectUser(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })));
    const link = document.createElement('button');
    el.append(link);
    expectUser(() => link.focus());

    vi.advanceTimersByTime(USER_SCROLL_MS);
    el.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(10_000);
    expect(intent.isUserScroll()).toBe(true);
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(intent.isUserScroll()).toBe(false);
  });

  it('does not count zooming, tapping, or typing in the composer as scrolling', () => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4, ctrlKey: true }));
    touch('touchstart', 100);
    touch('touchmove', 101);
    el.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch' }));
    el.dispatchEvent(new MouseEvent('click'));
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.mayHaveOpened()).toBe(true);
  });

  it('blames the layout for a while after a send or resize, unless the reader takes over', () => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }));
    intent.noteSend();
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.isLayoutShift()).toBe(true);
    vi.advanceTimersByTime(LAYOUT_SHIFT_MS - 1);
    expect(intent.isLayoutShift()).toBe(true);
    window.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(LAYOUT_SHIFT_MS - 1);
    expect(intent.isLayoutShift()).toBe(true);
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }));
    expect(intent.isLayoutShift()).toBe(false);
    vi.advanceTimersByTime(LAYOUT_SHIFT_MS);
    expect(intent.isLayoutShift()).toBe(false);
  });

  it('treats focus and viewport changes as a layout shift only where there is a software keyboard', () => {
    setTouchPoints(0);
    composer.focus();
    composer.blur();
    window.dispatchEvent(new Event('resize'));
    intent.noteLayoutShift();
    expect(intent.isLayoutShift()).toBe(false);
    setTouchPoints(5);
    composer.focus();
    expect(intent.isLayoutShift()).toBe(true);
    vi.advanceTimersByTime(LAYOUT_SHIFT_MS);
    composer.blur();
    expect(intent.isLayoutShift()).toBe(true);
  });

  it('reports typing inside the transcript until it is left, removed, or sent', () => {
    const input = document.createElement('input');
    input.scrollIntoView = vi.fn();
    el.append(input);
    expect(intent.isEditing()).toBe(false);
    input.focus();
    expect(intent.isEditing()).toBe(true);
    intent.keepEditedInView();
    expect(input.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    input.blur();
    // Still paused: the blur may belong to a press on a button next to the field.
    expect(intent.isEditing()).toBe(true);
    intent.keepEditedInView();
    expect(input.scrollIntoView).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(intent.isEditing()).toBe(false);
    input.focus();
    intent.noteSend();
    expect(intent.isEditing()).toBe(false);
    composer.focus();
    expect(intent.isEditing()).toBe(false);
  });

  it('announces the end of typing once focus has left every field and the press is over', () => {
    detach();
    const onEditingEnd = vi.fn();
    detach = intent.attach(el, onEditingEnd);
    const [first, second] = [document.createElement('input'), document.createElement('input')];
    el.append(first, second);
    first.focus();
    second.focus();
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(onEditingEnd).not.toHaveBeenCalled();
    el.dispatchEvent(new Event('pointerdown'));
    second.blur();
    vi.advanceTimersByTime(USER_SCROLL_MS * 3);
    expect(onEditingEnd).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(onEditingEnd).toHaveBeenCalledTimes(1);
  });

  it('drops a reveal asked for before the last send', () => {
    const row = document.createElement('div');
    row.scrollIntoView = vi.fn();
    el.append(row);
    const askedAt = Date.now();
    vi.advanceTimersByTime(100);
    intent.noteSend();
    revealForReader(row, { block: 'center' }, askedAt);
    expect(row.scrollIntoView).not.toHaveBeenCalled();
    expect(intent.isUserScroll()).toBe(false);
  });

  it('counts a find match opening a collapsed message as the reader', () => {
    const box = document.createElement('div');
    el.append(box);
    intent.noteLayoutShift();
    box.dispatchEvent(new Event('beforematch', { bubbles: true }));
    expect(intent.mayHaveOpened()).toBe(true);
    expect(intent.isLayoutShift()).toBe(false);
  });

  it('counts revealing something the reader asked for as the reader', () => {
    const row = document.createElement('div');
    row.scrollIntoView = vi.fn();
    el.append(row);
    intent.noteLayoutShift();
    revealForReader(row, { block: 'center' });
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(intent.isUserScroll()).toBe(true);
    expect(intent.isLayoutShift()).toBe(false);
  });

  it('stops listening and forgets everything once detached', () => {
    el.dispatchEvent(new MouseEvent('click'));
    intent.noteLayoutShift();
    detach();
    expect(intent.mayHaveOpened()).toBe(false);
    expect(intent.isLayoutShift()).toBe(false);
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }));
    window.dispatchEvent(new Event('resize'));
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.isLayoutShift()).toBe(false);
  });

  it.each(['touchend', 'touchcancel'])('hears %s on a node that has left the page', (type) => {
    const node = document.createElement('span');
    el.append(node);
    const release = vi.fn();
    onTouchRelease(node, release);
    node.remove();
    node.dispatchEvent(new Event(type));
    node.dispatchEvent(new Event(type));
    expect(release).toHaveBeenCalledTimes(1);
  });
});
