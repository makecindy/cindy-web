// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTouchSafePress } from './useTouchSafePress';

const BUTTON_RECT: DOMRect = {
  left: 100,
  top: 300,
  right: 134,
  bottom: 334,
  width: 34,
  height: 34,
  x: 100,
  y: 300,
  toJSON: () => ({}),
};

function makeTouchEvent(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  opts: {
    touches?: Array<{ identifier: number; clientX: number; clientY: number }>;
    changedTouches?: Array<{ identifier: number; clientX: number; clientY: number }>;
    cancelable?: boolean;
  } = {},
): Event {
  const ev = new Event(type, { bubbles: true, cancelable: opts.cancelable ?? true });
  const toList = (items: Array<{ identifier: number; clientX: number; clientY: number }>) => {
    const arr = [...items] as Array<{ identifier: number; clientX: number; clientY: number }> & {
      item?: (index: number) => { identifier: number; clientX: number; clientY: number } | null;
    };
    arr.item = (index: number) => arr[index] ?? null;
    return arr;
  };
  Object.defineProperty(ev, 'touches', { value: toList(opts.touches ?? []) });
  Object.defineProperty(ev, 'changedTouches', { value: toList(opts.changedTouches ?? []) });
  return ev;
}

describe('useTouchSafePress', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('activates on touchend when synthetic click is dropped, blurs active editable, and deduplicates trailing click', () => {
    const onPress = vi.fn();
    let keepFocus = false;

    function Harness() {
      const handlers = useTouchSafePress(onPress, {
        contextKey: 'thread-a',
        shouldBlurEditableAfterPress: () => !keepFocus,
      });
      return (
        <div>
          <textarea data-testid="input" />
          <button type="button" data-testid="btn" {...handlers}>
            Send
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    input.focus();
    expect(document.activeElement).toBe(input);

    const endEv = makeTouchEvent('touchend', {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
    });
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(endEv);
    });

    expect(endEv.defaultPrevented).toBe(true);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(input);

    // Trailing synthetic click within the guard window must not double-fire.
    act(() => {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(onPress).toHaveBeenCalledTimes(1);

    // Keyboard activation (Enter/Space) immediately after a touch tap must still work.
    act(() => {
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    });
    expect(onPress).toHaveBeenCalledTimes(2);

    // When shouldBlurEditableAfterPress returns false (e.g. stashed draft restored), keep focus.
    keepFocus = true;
    input.focus();
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(input);

    // Mouse click after a mouse pointerdown clears the touch click guard immediately.
    act(() => {
      const pointerDown = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(pointerDown, 'pointerType', { value: 'mouse' });
      btn.dispatchEvent(pointerDown);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(onPress).toHaveBeenCalledTimes(4);
  });

  it('ignores dragged touches, out-of-bounds releases, hidden targets, touchcancel, multi-touch elsewhere, and disabled buttons', () => {
    const onPress = vi.fn();

    function Harness({
      disabled = false,
      hidden = false,
    }: {
      disabled?: boolean;
      hidden?: boolean;
    }) {
      const handlers = useTouchSafePress(onPress, { disabled, contextKey: 'ctx' });
      return (
        <div>
          <div data-testid="other">Other</div>
          <div hidden={hidden}>
            <button type="button" data-testid="btn" disabled={disabled} {...handlers}>
              Send
            </button>
          </div>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    const other = container.querySelector<HTMLDivElement>('[data-testid="other"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    const rectSpy = vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    // Drag beyond tap slop
    const draggedEnd = makeTouchEvent('touchend', {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 117, clientY: 350 }],
    });
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchmove', {
          touches: [{ identifier: 1, clientX: 117, clientY: 340 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 340 }],
        }),
      );
      btn.dispatchEvent(draggedEnd);
    });
    expect(draggedEnd.defaultPrevented).toBe(false);
    expect(onPress).not.toHaveBeenCalled();

    // Release outside button hit slop
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 134, clientY: 334 }],
          changedTouches: [{ identifier: 2, clientX: 134, clientY: 334 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 146, clientY: 334 }],
        }),
      );
    });
    expect(onPress).not.toHaveBeenCalled();

    // Touch cancel
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 3, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 3, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(makeTouchEvent('touchcancel'));
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 3, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).not.toHaveBeenCalled();

    // Touch pointercancel (browser took over a pan) cancels tracked tap even if touchend still fires
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 30, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 30, clientX: 117, clientY: 317 }],
        }),
      );
      const pointerCancel = new Event('pointercancel', { bubbles: true });
      Object.defineProperty(pointerCancel, 'pointerType', { value: 'touch' });
      btn.dispatchEvent(pointerCancel);
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 30, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).not.toHaveBeenCalled();

    // Second finger touches elsewhere and lifts first -> original touch must be cancelled
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 4, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 4, clientX: 117, clientY: 317 }],
        }),
      );
      other.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [
            { identifier: 4, clientX: 117, clientY: 317 },
            { identifier: 5, clientX: 20, clientY: 20 },
          ],
          changedTouches: [{ identifier: 5, clientX: 20, clientY: 20 }],
        }),
      );
      other.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [{ identifier: 4, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 5, clientX: 20, clientY: 20 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 4, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).not.toHaveBeenCalled();

    // Button becomes hidden (e.g. incoming interaction card hides composer) before touchend
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 6, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 6, clientX: 117, clientY: 317 }],
        }),
      );
    });
    act(() => {
      root.render(<Harness hidden />);
    });
    rectSpy.mockReturnValue({
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 6, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).not.toHaveBeenCalled();

    // Disabled
    rectSpy.mockReturnValue(BUTTON_RECT);
    act(() => {
      root.render(<Harness disabled />);
    });
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 7, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 7, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 7, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).not.toHaveBeenCalled();
  });

  it('cancels tracked touch and deferred IME submission when contextKey changes (e.g. switching threads)', () => {
    vi.useFakeTimers();
    const sent: string[] = [];

    function Harness({ contextKey, text }: { contextKey: string; text: string }) {
      const composingRef = useRef(true);
      const handlers = useTouchSafePress(
        () => {
          sent.push(`${contextKey}:${text}`);
        },
        {
          contextKey,
          isComposing: () => composingRef.current,
        },
      );
      return (
        <div>
          <textarea data-testid="input" defaultValue={text} />
          <button type="button" data-testid="btn" {...handlers}>
            Send
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness contextKey="thread-a" text="draft-a" />);
    });
    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    // 1. Switch context between touchstart and touchend: thread-b must NOT send on touchend OR trailing synthetic click.
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });
    act(() => {
      root.render(<Harness contextKey="thread-b" text="draft-b" />);
    });
    const staleEndEv = makeTouchEvent('touchend', {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
    });
    act(() => {
      btn.dispatchEvent(staleEndEv);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(staleEndEv.defaultPrevented).toBe(true);
    expect(sent).toEqual([]);

    // Independent mouse click on thread-b after the cancelled touch still works.
    act(() => {
      const pointerDown = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(pointerDown, 'pointerType', { value: 'mouse' });
      btn.dispatchEvent(pointerDown);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sent).toEqual(['thread-b:draft-b']);
    sent.length = 0;

    // 2. Switch context while deferred IME submission is waiting: thread-c must NOT send.
    input.focus();
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
    });
    act(() => {
      root.render(<Harness contextKey="thread-c" text="draft-c" />);
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(sent).toEqual([]);
  });

  it('waits for asynchronous IME composition settlement on blur before submitting', () => {
    vi.useFakeTimers();
    const submitted: string[] = [];

    function Harness() {
      const [text, setText] = useState('nihao');
      const composingRef = useRef(true);
      const handlers = useTouchSafePress(
        () => {
          submitted.push(text);
        },
        {
          contextKey: 'ime-thread',
          isComposing: () => composingRef.current,
          shouldBlurEditableAfterPress: () => true,
        },
      );
      return (
        <div>
          <textarea
            data-testid="input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={(e) => {
              const target = e.currentTarget;
              // Simulate an IME that commits marked text 15ms after blur via state update + compositionend
              // (even when state update and settlement timer run before React flushes a separate render).
              setTimeout(() => {
                composingRef.current = false;
                setText('你好');
                target.dispatchEvent(new CompositionEvent('compositionend', { data: '你好' }));
              }, 15);
            }}
          />
          <button type="button" data-testid="btn" {...handlers}>
            Send
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);
    input.focus();

    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });

    expect(document.activeElement).not.toBe(input);
    // A second tap while IME settlement is pending must NOT bypass settlement with uncommitted text.
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(submitted).toEqual([]);

    // At t=0 and t=10ms, composition is still active -> must NOT prematurely send "nihao".
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(submitted).toEqual([]);

    // At t=15ms, IME commits "你好" + fires compositionend -> next tick submits exact "你好".
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(submitted).toEqual(['你好']);
  });

  it('cancels deferred submission instead of sending uncommitted text when IME never settles', () => {
    vi.useFakeTimers();
    const submitted: string[] = [];

    function Harness() {
      const handlers = useTouchSafePress(
        () => {
          submitted.push('nihao');
        },
        {
          contextKey: 'stuck-ime',
          isComposing: () => true,
        },
      );
      return (
        <div>
          <textarea data-testid="input" defaultValue="nihao" />
          <button type="button" data-testid="btn" {...handlers}>
            Send
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);
    input.focus();

    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(submitted).toEqual([]);

    // A second tap after blur while composition is still stuck must also refuse to send uncommitted text.
    expect(document.activeElement).not.toBe(input);
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(submitted).toEqual([]);
  });

  it('does not steal focus again when an async press resolves after the user refocused the editor', async () => {
    let resolvePress!: () => void;
    const onPress = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePress = resolve;
        }),
    );

    function Harness() {
      const handlers = useTouchSafePress(onPress, {
        contextKey: 'async-stop',
        shouldBlurEditableAfterPress: () => true,
      });
      return (
        <div>
          <textarea data-testid="input" />
          <button type="button" data-testid="btn" {...handlers}>
            Stop
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    input.focus();
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(input);

    // User deliberately refocuses the editor while the async abort/action is still in flight.
    input.focus();
    expect(document.activeElement).toBe(input);

    await act(async () => {
      resolvePress();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(input);
  });

  it('blurs after an async press clears the draft even when contextKey updates, as long as blurContextKey stays stable', async () => {
    let resolvePress!: () => void;

    function Harness() {
      const [draft, setDraft] = useState('/plan');
      const [draftVersion, setDraftVersion] = useState(0);
      const draftRef = useRef(draft);
      draftRef.current = draft;

      const handlers = useTouchSafePress(
        () =>
          new Promise<void>((resolve) => {
            resolvePress = () => {
              draftRef.current = '';
              setDraft('');
              setDraftVersion((v) => v + 1);
              resolve();
            };
          }),
        {
          contextKey: `thread-a\0${draftVersion}`,
          blurContextKey: 'thread-a',
          shouldBlurEditableAfterPress: () => !draftRef.current.trim(),
        },
      );
      return (
        <div>
          <textarea data-testid="input" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="button" data-testid="btn" {...handlers}>
            Send
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    input.focus();
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });
    // Still focused while async command check is pending and draft is non-empty.
    expect(document.activeElement).toBe(input);

    await act(async () => {
      resolvePress();
      await Promise.resolve();
    });
    // Once async send finishes and clears draft (bumping draftVersion), editor blurs cleanly.
    expect(document.activeElement).not.toBe(input);
  });

  it('does not drop assistive-tech or non-touch clicks during the post-touch window while still deduplicating touch-synthesized clicks', () => {
    const onPress = vi.fn();

    function Harness() {
      const handlers = useTouchSafePress(onPress, { contextKey: 'a11y' });
      return (
        <button type="button" data-testid="btn" {...handlers}>
          Send
        </button>
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    // 1. Touch tap whose preventDefault suppresses the browser's own synthetic click.
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(1);

    // 2. Assistive-tech / VoiceOver activation (MouseEvent click with detail === 0, no pointerdown/keydown)
    //    within the 500ms guard window must still activate the button.
    act(() => {
      btn.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          detail: 0,
          clientX: 117,
          clientY: 317,
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(2);

    // 3. Modern PointerEvent-shaped assistive click (`pointerType: ''`) also passes through.
    act(() => {
      const assistivePointerClick = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 0,
      });
      Object.defineProperty(assistivePointerClick, 'pointerType', { value: '' });
      btn.dispatchEvent(assistivePointerClick);
    });
    expect(onPress).toHaveBeenCalledTimes(3);

    // 4. A trailing PointerEvent-shaped touch click (`pointerType: 'touch'`) is still suppressed.
    act(() => {
      const touchClick = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 1,
        clientX: 117,
        clientY: 317,
      });
      Object.defineProperty(touchClick, 'pointerType', { value: 'touch' });
      btn.dispatchEvent(touchClick);
    });
    expect(onPress).toHaveBeenCalledTimes(3);

    // 4b. A trailing compatibility click with unknown/empty pointerType (''), detail: 1,
    //     and matching tap coordinates is also suppressed so it cannot double-submit.
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 10, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 10, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 10, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(4);
    act(() => {
      const unknownPointerCompatClick = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 1,
        clientX: 117,
        clientY: 317,
      });
      Object.defineProperty(unknownPointerCompatClick, 'pointerType', { value: '' });
      btn.dispatchEvent(unknownPointerCompatClick);
    });
    expect(onPress).toHaveBeenCalledTimes(4);

    // 5. Non-touch pen pointerdown clears the guard immediately.
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(5);
    act(() => {
      const penDown = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(penDown, 'pointerType', { value: 'pen' });
      btn.dispatchEvent(penDown);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(onPress).toHaveBeenCalledTimes(6);
  });

  it('cancels a pending IME touch wait when recovery version advances, allowing a subsequent tap immediately', () => {
    vi.useFakeTimers();
    const onPress = vi.fn();
    let composing = true;
    let recoveryVersion = 0;

    function Harness() {
      const handlers = useTouchSafePress(onPress, {
        contextKey: 'group-ime',
        isComposing: () => composing,
        getImeRecoveryVersion: () => recoveryVersion,
      });
      return (
        <div>
          <textarea data-testid="input" />
          <button type="button" data-testid="btn" {...handlers}>
            Send
          </button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="btn"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(BUTTON_RECT);

    // 1. Tap starts waiting for IME settlement while composing is true.
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 1, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 117, clientY: 317 }],
        }),
      );
    });

    // 2. Fallback timeout recovers stuck IME mid-wait (before 150ms): pending tap must NOT fire.
    act(() => {
      vi.advanceTimersByTime(50);
    });
    recoveryVersion += 1;
    composing = false;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(onPress).not.toHaveBeenCalled();

    // 3. Even a follow-up tap 1ms after fallback recovery (before the next 10ms poll) sends cleanly.
    composing = true;
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 2, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 2, clientX: 117, clientY: 317 }],
        }),
      );
    });
    recoveryVersion += 1;
    composing = false;
    act(() => {
      vi.advanceTimersByTime(1);
    });
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 3, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 3, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 3, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(1);

    // 4. A touch gesture that starts before fallback recovery and releases after it is cancelled
    //    (along with its trailing synthetic click), while a fresh tap afterwards sends cleanly.
    composing = true;
    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 4, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 4, clientX: 117, clientY: 317 }],
        }),
      );
    });
    recoveryVersion += 1;
    composing = false;
    const spanningEndEv = makeTouchEvent('touchend', {
      touches: [],
      changedTouches: [{ identifier: 4, clientX: 117, clientY: 317 }],
    });
    act(() => {
      btn.dispatchEvent(spanningEndEv);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(spanningEndEv.defaultPrevented).toBe(true);
    expect(onPress).toHaveBeenCalledTimes(1);

    act(() => {
      btn.dispatchEvent(
        makeTouchEvent('touchstart', {
          touches: [{ identifier: 5, clientX: 117, clientY: 317 }],
          changedTouches: [{ identifier: 5, clientX: 117, clientY: 317 }],
        }),
      );
      btn.dispatchEvent(
        makeTouchEvent('touchend', {
          touches: [],
          changedTouches: [{ identifier: 5, clientX: 117, clientY: 317 }],
        }),
      );
    });
    expect(onPress).toHaveBeenCalledTimes(2);
  });
});
