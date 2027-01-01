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

    // Primary stylus tip contact also counts as holding the pointer; secondary buttons do not.
    el.dispatchEvent(
      Object.assign(new Event('pointerdown'), { pointerType: 'pen', button: 0, ctrlKey: false }),
    );
    vi.advanceTimersByTime(USER_SCROLL_MS * 2);
    expect(intent.isUserScroll()).toBe(true);
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(intent.isUserScroll()).toBe(false);
  });

  it('ignores non-primary and Ctrl+left clicks and clears mouseHeld on contextmenu without marking user scroll', () => {
    detach();
    const onEditingEnd = vi.fn();
    detach = intent.attach(el, onEditingEnd);
    const input = document.createElement('input');
    el.append(input);

    // Right click, middle click, secondary stylus button, and macOS Ctrl+left click do not latch mouseHeld.
    intent.noteLayoutShift();
    for (const init of [
      { pointerType: 'mouse', button: 2, ctrlKey: false },
      { pointerType: 'mouse', button: 1, ctrlKey: false },
      { pointerType: 'pen', button: 2, ctrlKey: false },
      { pointerType: 'mouse', button: 0, ctrlKey: true },
    ]) {
      el.dispatchEvent(Object.assign(new Event('pointerdown'), init));
      expect(intent.isUserScroll()).toBe(false);
      expect(intent.isLayoutShift()).toBe(true);
    }

    // Blurring an edited field after right-clicking / Ctrl+clicking settles after USER_SCROLL_MS (no infinite loop).
    input.focus();
    vi.advanceTimersByTime(USER_SCROLL_MS);
    el.dispatchEvent(
      Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 2, ctrlKey: false }),
    );
    window.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    input.blur();
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(intent.isEditing()).toBe(false);
    expect(onEditingEnd).toHaveBeenCalledTimes(1);

    // Even if mouseHeld was latched by a primary press, contextmenu clears it without noting a user scroll.
    intent.noteLayoutShift();
    el.dispatchEvent(
      Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 0, ctrlKey: false }),
    );
    expect(intent.isUserScroll()).toBe(true);
    window.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.isLayoutShift()).toBe(true);
  });

  it('does not count zooming, tapping, text-selection click release, or typing in the composer as scrolling', () => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4, ctrlKey: true }));
    touch('touchstart', 100);
    touch('touchmove', 101);
    el.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch' }));
    const field = document.createElement('input');
    el.append(field);
    field.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(intent.mayHaveOpened()).toBe(false);
    field.remove();
    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
    } as Selection);
    try {
      el.dispatchEvent(new MouseEvent('click'));
      expect(intent.mayHaveOpened()).toBe(false);
    } finally {
      selectionSpy.mockRestore();
    }
    el.dispatchEvent(new MouseEvent('click'));
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.mayHaveOpened()).toBe(true);
  });

  it('clears prior userAt and openedAt on clearUserScroll without clearing held mouse or starting a layout shift', () => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }));
    el.dispatchEvent(new MouseEvent('click'));
    expect(intent.isUserScroll()).toBe(true);
    expect(intent.mayHaveOpened()).toBe(true);
    intent.clearUserScroll();
    expect(intent.isUserScroll()).toBe(false);
    expect(intent.mayHaveOpened()).toBe(false);
    expect(intent.isLayoutShift()).toBe(false);

    el.dispatchEvent(new Event('pointerdown'));
    intent.clearUserScroll();
    expect(intent.isUserScroll()).toBe(true);
    window.dispatchEvent(new Event('pointerup'));
  });

  it('ignores prevented scroll keys and scroll keys on unrelated controls outside the transcript', () => {
    const outerMenu = document.createElement('div');
    document.body.append(outerMenu);
    const prevent = (e: Event) => e.preventDefault();
    el.addEventListener('keydown', prevent);
    try {
      outerMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(intent.isUserScroll()).toBe(false);

      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      expect(intent.isUserScroll()).toBe(false);

      el.removeEventListener('keydown', prevent);
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      expect(intent.isUserScroll()).toBe(true);
    } finally {
      el.removeEventListener('keydown', prevent);
      outerMenu.remove();
    }
  });

  it('ignores wheel and touch gestures targeting a nested scrollable child box', () => {
    const inner = document.createElement('div');
    const innerChild = document.createElement('span');
    inner.style.overflowY = 'auto';
    Object.defineProperty(inner, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(inner, 'scrollHeight', { value: 300, configurable: true });
    inner.scrollTop = 40;
    inner.append(innerChild);
    el.append(inner);

    // Wheel and touch drags inside an already-scrolled inner box do not count as transcript scroll.
    innerChild.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
    expect(intent.isUserScroll()).toBe(false);
    innerChild.dispatchEvent(
      Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{ clientY: 100 }] }),
    );
    innerChild.dispatchEvent(
      Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientY: 120 }] }),
    );
    expect(intent.isUserScroll()).toBe(false);

    // Wheeling down and dragging upward at scrollTop = 0 inside an overflowing inner box still target the inner box.
    inner.scrollTop = 0;
    innerChild.dispatchEvent(new WheelEvent('wheel', { deltaY: 12, bubbles: true }));
    expect(intent.isUserScroll()).toBe(false);
    innerChild.dispatchEvent(
      Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{ clientY: 100 }] }),
    );
    innerChild.dispatchEvent(
      Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientY: 80 }] }),
    );
    expect(intent.isUserScroll()).toBe(false);

    // Dragging downward at scrollTop = 0 scroll-chains upward to the transcript and counts as user scroll.
    innerChild.dispatchEvent(
      Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientY: 120 }] }),
    );
    expect(intent.isUserScroll()).toBe(true);
    vi.advanceTimersByTime(USER_SCROLL_MS);
    expect(intent.isUserScroll()).toBe(false);

    // Wheeling up at scrollTop = 0 scroll-chains to the transcript and counts as user scroll.
    innerChild.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
    expect(intent.isUserScroll()).toBe(true);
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

  it.each([
    ['desktop', 0, false],
    ['touch', 5, true],
  ])(
    'ends editing immediately when focus moves from a transcript field to the composer (%s)',
    (_kind, touchPoints, expectLayoutShift) => {
      detach();
      setTouchPoints(touchPoints);
      const onEditingEnd = vi.fn();
      detach = intent.attach(el, onEditingEnd);
      const input = document.createElement('input');
      const innerBtn = document.createElement('button');
      const outerBtn = document.createElement('button');
      el.append(input, innerBtn);
      document.body.append(outerBtn);
      try {
        // Moving focus directly to the external composer ends editing immediately with no 500ms lag.
        input.focus();
        expect(intent.isEditing()).toBe(true);
        composer.focus();
        expect(intent.isEditing()).toBe(false);
        expect(intent.isLayoutShift()).toBe(expectLayoutShift);
        if (expectLayoutShift) expect(intent.isUserScroll()).toBe(false);
        expect(onEditingEnd).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(USER_SCROLL_MS * 2);
        expect(onEditingEnd).toHaveBeenCalledTimes(1);

        // Moving focus to a button inside the transcript keeps the 500ms buffer.
        onEditingEnd.mockClear();
        input.focus();
        innerBtn.focus();
        expect(intent.isEditing()).toBe(true);
        expect(onEditingEnd).not.toHaveBeenCalled();
        vi.advanceTimersByTime(USER_SCROLL_MS);
        expect(intent.isEditing()).toBe(false);
        expect(onEditingEnd).toHaveBeenCalledTimes(1);

        // Moving focus to a non-editable button outside the transcript also keeps the 500ms buffer.
        onEditingEnd.mockClear();
        input.focus();
        outerBtn.focus();
        expect(intent.isEditing()).toBe(true);
        expect(onEditingEnd).not.toHaveBeenCalled();
        vi.advanceTimersByTime(USER_SCROLL_MS);
        expect(intent.isEditing()).toBe(false);
        expect(onEditingEnd).toHaveBeenCalledTimes(1);
      } finally {
        outerBtn.remove();
      }
    },
  );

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
