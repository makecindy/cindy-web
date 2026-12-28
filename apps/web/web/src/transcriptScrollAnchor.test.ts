// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  advanceTranscriptScrollSnapshot,
  capturePinnedElementScrollSnapshot,
  captureTranscriptScrollSnapshot,
  computeTranscriptAnchorShift,
  createProgrammaticScrollGuard,
  detectPendingUpwardScrollDelta,
  isScrolledInnerBox,
  isTranscriptNonOverflowing,
  measureTranscriptAnchorShift,
  resolveTranscriptAnchorTargetTop,
  restoreTranscriptScrollAnchor,
  shouldReattachNonOverflowing,
  shouldReconcileClampedAnchor,
} from './transcriptScrollAnchor';

function mockRect(el: HTMLElement, getRect: () => { top: number; height: number; width?: number }) {
  el.getBoundingClientRect = () => {
    const { top, height, width = 400 } = getRect();
    return {
      top,
      bottom: top + height,
      left: 0,
      right: width,
      width,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect;
  };
}

describe('transcriptScrollAnchor', () => {
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    container?.remove();
    container = null;
  });

  function setupContainer(viewHeight = 400, initialScrollTop = 500) {
    container = document.createElement('div');
    document.body.appendChild(container);
    let scrollTop = initialScrollTop;
    let scrollHeight = 2000;
    Object.defineProperty(container, 'clientHeight', { value: viewHeight, configurable: true });
    Object.defineProperty(container, 'scrollHeight', {
      get: () => scrollHeight,
      set: (v: number) => {
        scrollHeight = v;
      },
      configurable: true,
    });
    Object.defineProperty(container, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });
    mockRect(container, () => ({ top: 100, height: viewHeight }));
    return {
      container,
      getScrollTop: () => scrollTop,
      setScrollTop: (v: number) => {
        scrollTop = v;
      },
      setScrollHeight: (v: number) => {
        scrollHeight = v;
      },
    };
  }

  it('prefers leaf items starting inside the viewport over straddling wrappers and stays invariant to concurrent user scrolling', () => {
    const env = setupContainer(400, 500);
    // Content-space positions of rows
    let wrapperTop = 200;
    let wrapperHeight = 400;
    let child1Top = 220;
    let child1Height = 320; // straddles top of viewport (500): bottom = 540
    let child2Top = 560; // starts inside viewport (+60 from viewport top)
    let child2Height = 140;

    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-transcript-key', 'work-1');
    const child1 = document.createElement('div');
    child1.setAttribute('data-transcript-key', 'm-1');
    const child2 = document.createElement('div');
    child2.setAttribute('data-transcript-key', 'm-2');
    wrapper.appendChild(child1);
    wrapper.appendChild(child2);
    env.container.appendChild(wrapper);

    mockRect(wrapper, () => ({ top: 100 + wrapperTop - env.getScrollTop(), height: wrapperHeight }));
    mockRect(child1, () => ({ top: 100 + child1Top - env.getScrollTop(), height: child1Height }));
    mockRect(child2, () => ({ top: 100 + child2Top - env.getScrollTop(), height: child2Height }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    );
    expect(snap).not.toBeNull();
    expect(snap!.anchors[0]?.key).toBe('m-2');
    expect(snap!.fallbackWrappers[0]?.key).toBe('work-1');

    // Concurrent user scroll alone (no layout change above) produces 0 shift.
    env.setScrollTop(440);
    expect(computeTranscriptAnchorShift(env.container, snap!, 'data-transcript-key')).toBe(0);

    // Child 1 above m-2 collapses by 200px while the user also scrolled: shift is purely -200.
    child1Height = 120;
    child2Top = 360;
    wrapperHeight = 200;
    expect(computeTranscriptAnchorShift(env.container, snap!, 'data-transcript-key')).toBe(-200);
  });

  it('tracks an inner visible block when a single tall item spans the viewport top', () => {
    const env = setupContainer(400, 600);
    let itemTop = 100;
    let headingTop = 640; // +40 inside viewport

    const item = document.createElement('div');
    item.setAttribute('data-transcript-key', 'live-msg');
    const heading = document.createElement('h3');
    heading.textContent = 'Section 8';
    item.appendChild(heading);
    env.container.appendChild(item);

    mockRect(item, () => ({ top: 100 + itemTop - env.getScrollTop(), height: 1400 }));
    mockRect(heading, () => ({ top: 100 + headingTop - env.getScrollTop(), height: 30 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    );
    expect(snap?.anchors[0]?.key).toBe('live-msg');
    expect(snap?.anchors[0]?.subNode).toBe(heading);

    // A diagram inside the same message above Section 8 grows by +150px (itemTop unchanged!).
    headingTop = 790;
    expect(computeTranscriptAnchorShift(env.container, snap!, 'data-transcript-key')).toBe(150);
  });

  it('falls back to wrapper anchor when leaf children collapse into a fold, and to scrollHeight delta on prepend', () => {
    const env = setupContainer(400, 500);
    let wrapperTop = 520;
    let childTop = 550;

    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-transcript-key', 'work-2');
    const foldSection = document.createElement('div');
    foldSection.className = 'nara-fold-section';
    foldSection.setAttribute('data-open', 'true');
    const child = document.createElement('div');
    child.setAttribute('data-transcript-key', 'm-child');
    foldSection.appendChild(child);
    wrapper.appendChild(foldSection);
    env.container.appendChild(wrapper);

    mockRect(wrapper, () => ({ top: 100 + wrapperTop - env.getScrollTop(), height: 200 }));
    mockRect(child, () => ({ top: 100 + childTop - env.getScrollTop(), height: 120 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    );
    expect(snap?.anchors[0]?.key).toBe('m-child');
    expect(snap?.fallbackWrappers[0]?.key).toBe('work-2');

    // Fold closes (child is now inside data-open="false") and something above shifts wrapper down +80px.
    foldSection.setAttribute('data-open', 'false');
    wrapperTop = 600;
    expect(computeTranscriptAnchorShift(env.container, snap!, 'data-transcript-key')).toBe(80);

    // If all anchored elements disappear during a prepend, prepend fallback uses scrollHeight delta.
    wrapper.remove();
    env.setScrollHeight(2650);
    expect(computeTranscriptAnchorShift(env.container, snap!, 'data-transcript-key', 'prepend')).toBe(650);
    expect(computeTranscriptAnchorShift(env.container, snap!, 'data-transcript-key', 'none')).toBeNull();
  });

  it('prevents sub-pixel drift across multi-frame transitions when scrollTop floors fractional updates', () => {
    const env = setupContainer(400, 500);
    let rowContentTop = 540;
    const row = document.createElement('div');
    row.setAttribute('data-transcript-key', 'm-steady');
    env.container.appendChild(row);
    mockRect(row, () => ({ top: 100 + rowContentTop - env.getScrollTop(), height: 100 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    )!;
    const initialViewportTop = row.getBoundingClientRect().top;

    // Simulate 20 animation frames each growing by 1.4px above the anchor, with WebKit-style floor on scrollTop.
    for (let frame = 0; frame < 20; frame += 1) {
      rowContentTop += 1.4;
      const measured = measureTranscriptAnchorShift(env.container, snap, 'data-transcript-key')!;
      if (Math.abs(measured.shift) >= 0.5) {
        const before = env.getScrollTop();
        const floored = Math.floor(Math.round(before + measured.shift));
        env.setScrollTop(floored);
        advanceTranscriptScrollSnapshot(
          env.container,
          snap,
          'data-transcript-key',
          env.getScrollTop() - before,
          env.getScrollTop(),
          measured.matched,
        );
      }
    }

    expect(Math.abs(row.getBoundingClientRect().top - initialViewportTop)).toBeLessThanOrEqual(0.5);
  });

  it('keeps enclosing wrapper fallbacks when earlier sibling children sit above the viewport and refreshes outer baselines independently of inner shifts', () => {
    const env = setupContainer(400, 500);
    // [wrapper, child1 (above viewport), child2 (visible, straddling with inner heading)]
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-transcript-key', 'work-wrap');
    const child1 = document.createElement('div');
    child1.setAttribute('data-transcript-key', 'c-above');
    const child2 = document.createElement('div');
    child2.setAttribute('data-transcript-key', 'c-tall');
    const heading = document.createElement('h3');
    heading.textContent = 'Inner heading';
    child2.appendChild(heading);
    wrapper.appendChild(child1);
    wrapper.appendChild(child2);
    env.container.appendChild(wrapper);

    let wrapperTop = 100;
    let child2Top = 300;
    let headingTop = 550;
    mockRect(wrapper, () => ({ top: 100 + wrapperTop - env.getScrollTop(), height: 1000 }));
    mockRect(child1, () => ({ top: 100 + 120 - env.getScrollTop(), height: 150 })); // bottom=270 <= 500
    mockRect(child2, () => ({ top: 100 + child2Top - env.getScrollTop(), height: 800 })); // straddles 500
    mockRect(heading, () => ({ top: 100 + headingTop - env.getScrollTop(), height: 30 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    )!;
    // Enclosing wrapper must be captured even though child1 precedes child2 above the viewport.
    expect(snap.fallbackWrappers[0]?.key).toBe('work-wrap');
    expect(snap.anchors[0]?.subNode).toBe(heading);

    // Diagram inside child2 above heading grows +150px (child2Top unchanged at 300, headingTop -> 700).
    headingTop = 700;
    const m1 = measureTranscriptAnchorShift(env.container, snap, 'data-transcript-key')!;
    expect(m1.shift).toBe(150);
    env.setScrollTop(env.getScrollTop() + 150);
    advanceTranscriptScrollSnapshot(
      env.container,
      snap,
      'data-transcript-key',
      150,
      env.getScrollTop(),
      m1.matched,
    );

    // Now heading DOM node is replaced (unmounted), falling back to child2's key -> shift must be 0, NOT -150!
    heading.remove();
    const m2 = measureTranscriptAnchorShift(env.container, snap, 'data-transcript-key')!;
    expect(m2.shift).toBe(0);
  });

  it('accounts for browser scroll clamping without double-subtracting when content above shrinks', () => {
    const env = setupContainer(400, 960);
    env.setScrollHeight(1400); // maxTop = 1000
    let rowContentTop = 1000; // viewport top = +40
    const row = document.createElement('div');
    row.setAttribute('data-transcript-key', 'm-near-end');
    env.container.appendChild(row);
    mockRect(row, () => ({ top: 100 + rowContentTop - env.getScrollTop(), height: 100 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    )!;
    expect(snap.prevScrollTop).toBe(960);

    // 200px above collapses -> scrollHeight drops to 1200 (maxTop = 800), browser clamps scrollTop to 800.
    rowContentTop = 800;
    env.setScrollHeight(1200);
    env.setScrollTop(800);

    const measured = measureTranscriptAnchorShift(env.container, snap, 'data-transcript-key')!;
    expect(measured.shift).toBe(-200);
    const { baseScrollTop, targetTop } = resolveTranscriptAnchorTargetTop(
      env.container,
      snap,
      measured.shift,
    );
    expect(baseScrollTop).toBe(960);
    expect(targetTop).toBe(760);

    env.setScrollTop(targetTop);
    advanceTranscriptScrollSnapshot(
      env.container,
      snap,
      'data-transcript-key',
      env.getScrollTop() - baseScrollTop,
      env.getScrollTop(),
      measured.matched,
    );
    // Viewport offset stays at 100 + 40 = 140 (exact 0px jump, not double-subtracted to 600!)
    expect(row.getBoundingClientRect().top).toBe(140);
  });

  it('prioritizes a visible sub-block inside a straddling message over later rows, while skipping hidden fold sub-blocks', () => {
    const env = setupContainer(400, 500);
    let tallTop = 100;
    let paraTop = 530; // starts inside viewport (+30)
    let nextRowTop = 820; // also starts inside viewport (+320)

    const tallMsg = document.createElement('div');
    tallMsg.setAttribute('data-transcript-key', 'm-tall');
    const foldBody = document.createElement('div');
    foldBody.className = 'nara-fold-section';
    foldBody.setAttribute('data-open', 'true');
    const para = document.createElement('p');
    para.textContent = 'Currently read paragraph';
    foldBody.appendChild(para);
    tallMsg.appendChild(foldBody);

    const nextRow = document.createElement('div');
    nextRow.setAttribute('data-transcript-key', 'm-next');

    env.container.appendChild(tallMsg);
    env.container.appendChild(nextRow);

    mockRect(tallMsg, () => ({ top: 100 + tallTop - env.getScrollTop(), height: 700 }));
    mockRect(para, () => ({ top: 100 + paraTop - env.getScrollTop(), height: 40 }));
    mockRect(nextRow, () => ({ top: 100 + nextRowTop - env.getScrollTop(), height: 120 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    )!;
    expect(snap.anchors[0]?.subNode).toBe(para);
    expect(snap.anchors[0]?.subNodeOnly).toBe(true);
    expect(snap.anchors[1]?.key).toBe('m-next');

    // A diagram below `para` inside `m-tall` grows +200px, pushing `m-next` down while `para` stays put.
    nextRowTop = 1020;
    const m1 = measureTranscriptAnchorShift(env.container, snap, 'data-transcript-key')!;
    expect(m1.shift).toBe(0);
    advanceTranscriptScrollSnapshot(env.container, snap, 'data-transcript-key', 0, 500, m1.matched);

    // Now the straddling fold closes (`data-open="false"`), hiding `para` and pulling `m-next` up -300px.
    // Because `anchors[0]` is `subNodeOnly`, matching skips `m-tall`'s unmoving outer top and uses `m-next`.
    foldBody.setAttribute('data-open', 'false');
    nextRowTop = 720;
    const m2 = measureTranscriptAnchorShift(env.container, snap, 'data-transcript-key')!;
    expect(m2.shift).toBe(-300);
    expect(m2.matched?.item.key).toBe('m-next');
  });

  it('captures a visible wrapper when its keyed descendants are all hidden inside a closing fold', () => {
    const env = setupContainer(400, 500);
    let wrapperTop = 540;

    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-transcript-key', 'work-closing');
    const foldBody = document.createElement('div');
    foldBody.className = 'nara-fold-section';
    foldBody.setAttribute('data-open', 'false');
    const hiddenChild = document.createElement('div');
    hiddenChild.setAttribute('data-transcript-key', 'm-hidden');
    foldBody.appendChild(hiddenChild);
    wrapper.appendChild(foldBody);
    env.container.appendChild(wrapper);

    mockRect(wrapper, () => ({ top: 100 + wrapperTop - env.getScrollTop(), height: 80 }));
    mockRect(hiddenChild, () => ({ top: 100 + wrapperTop + 30 - env.getScrollTop(), height: 40 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    )!;
    expect(snap.anchors).toHaveLength(0);
    expect(snap.fallbackWrappers).toHaveLength(1);
    expect(snap.fallbackWrappers[0]?.key).toBe('work-closing');

    wrapperTop = 690;
    expect(computeTranscriptAnchorShift(env.container, snap, 'data-transcript-key')).toBe(150);
  });

  it('guards programmatic scroll writes with next-frame rAF expiry and does not arm on no-op writes', () => {
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback; cancelled: boolean }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const entry = { id: nextRafId++, cb, cancelled: false };
      rafQueue.push(entry);
      return entry.id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const entry = rafQueue.find((item) => item.id === id);
      if (entry) entry.cancelled = true;
    });

    try {
      const env = setupContainer(400, 1600);
      const guard = createProgrammaticScrollGuard();

      // Already at bottom (maxTop = 1600) with matching prevScrollTop: apply and noteScroll must NOT arm.
      expect(guard.apply(env.container, 2000, 1600)).toBe(1600);
      expect(guard.consume(1599.7)).toBe(false);
      guard.noteScroll(1600, 1600, 1600);
      expect(guard.consume(1599.7)).toBe(false);

      // Actual programmatic move arms and consumes a matching scroll event once.
      expect(guard.apply(env.container, 900, 1600)).toBe(900);
      expect(guard.consume(900.2)).toBe(true);
      expect(guard.consume(900.2)).toBe(false);

      // If no scroll event fires, the next animation frame expires the guard so later <0.5px scroll is not swallowed.
      expect(guard.apply(env.container, 600, 900)).toBe(600);
      for (const item of rafQueue.splice(0)) {
        if (!item.cancelled) item.cb(16);
      }
      expect(guard.consume(599.7)).toBe(false);

      // Clear cancels pending rAF and immediately disarms.
      expect(guard.apply(env.container, 300, 600)).toBe(300);
      guard.clear();
      expect(cancelSpy).toHaveBeenCalled();
      expect(guard.consume(300)).toBe(false);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('detects scrolled inner boxes, non-overflowing containers, pending upward scroll, clamped anchors, and restores anchors', () => {
    const env = setupContainer(400, 500);
    const inner = document.createElement('div');
    const leaf = document.createElement('span');
    inner.appendChild(leaf);
    env.container.appendChild(inner);

    Object.defineProperty(inner, 'scrollTop', { value: 0, configurable: true });
    expect(isScrolledInnerBox(leaf, env.container)).toBe(false);
    Object.defineProperty(inner, 'scrollTop', { value: 12, configurable: true });
    expect(isScrolledInnerBox(leaf, env.container)).toBe(true);
    expect(isScrolledInnerBox(env.container, env.container)).toBe(false);

    expect(isTranscriptNonOverflowing({ clientHeight: 400, scrollHeight: 400 })).toBe(true);
    expect(isTranscriptNonOverflowing({ clientHeight: 400, scrollHeight: 402 })).toBe(true);
    expect(isTranscriptNonOverflowing({ clientHeight: 400, scrollHeight: 403 })).toBe(false);
    expect(isTranscriptNonOverflowing({ clientHeight: 0, scrollHeight: 0 })).toBe(false);

    expect(
      detectPendingUpwardScrollDelta({ clientHeight: 400, scrollHeight: 1200, scrollTop: 790 }, 800),
    ).toBe(10);
    expect(
      detectPendingUpwardScrollDelta({ clientHeight: 400, scrollHeight: 1200, scrollTop: 800 }, 800),
    ).toBe(0);

    let rowTop = 540;
    const row = document.createElement('div');
    row.setAttribute('data-transcript-key', 'm-restore');
    env.container.appendChild(row);
    mockRect(row, () => ({ top: 100 + rowTop - env.getScrollTop(), height: 100 }));

    const snap = captureTranscriptScrollSnapshot(
      env.container,
      '[data-transcript-key]',
      'data-transcript-key',
    )!;
    expect(
      shouldReconcileClampedAnchor(
        { clientHeight: 400, scrollHeight: 800, scrollTop: 400, contains: () => false },
        snap,
      ),
    ).toBe(true);
    expect(
      shouldReconcileClampedAnchor(
        { clientHeight: 400, scrollHeight: 402, scrollTop: 2, contains: () => false },
        snap,
      ),
    ).toBe(false);

    rowTop = 660;
    const updated = restoreTranscriptScrollAnchor(env.container, snap, {
      itemSelector: '[data-transcript-key]',
      keyAttr: 'data-transcript-key',
      applyScrollTop: (nextTop) => env.setScrollTop(nextTop),
    });
    expect(updated).toBe(snap);
    expect(env.getScrollTop()).toBe(620);

    // Non-pinned non-overflowing container re-attaches immediately.
    expect(shouldReattachNonOverflowing(env.container, snap)).toBe(false); // currently 1200 > 400
    const nonOverflow = document.createElement('div');
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-expanded', 'true');
    nonOverflow.appendChild(toggle);
    let noClientH = 400;
    let noScrollH = 400;
    Object.defineProperty(nonOverflow, 'clientHeight', { get: () => noClientH, configurable: true });
    Object.defineProperty(nonOverflow, 'scrollHeight', { get: () => noScrollH, configurable: true });
    mockRect(nonOverflow, () => ({ top: 0, height: noClientH }));
    mockRect(toggle, () => ({ top: 20, height: 24 }));
    document.body.appendChild(nonOverflow);
    try {
      expect(shouldReattachNonOverflowing(nonOverflow, snap)).toBe(true);

      // Without preserveWhileExpanded, pinned snapshot re-attaches on non-overflowing containers.
      const plainPinned = capturePinnedElementScrollSnapshot(
        nonOverflow,
        toggle,
        '[data-transcript-key]',
        'data-transcript-key',
      )!;
      expect(plainPinned.pinnedToggle).toBeUndefined();
      expect(shouldReattachNonOverflowing(nonOverflow, plainPinned)).toBe(true);

      // With preserveWhileExpanded, stays held while toggle is mounted and expanded
      // (`aria-expanded="true"`), including across transient overflow loss, intermediate clamps,
      // and spacer-range scrolls at scrollTop=0.
      noScrollH = 720;
      const expandedPinned = capturePinnedElementScrollSnapshot(
        nonOverflow,
        toggle,
        '[data-transcript-key]',
        'data-transcript-key',
        { preserveWhileExpanded: true },
      )!;
      expect(expandedPinned.pinnedToggle).toBe(toggle);
      noScrollH = 402;
      expect(shouldReattachNonOverflowing(nonOverflow, expandedPinned)).toBe(false);
      expect(
        shouldReconcileClampedAnchor(
          {
            clientHeight: 400,
            scrollHeight: 402,
            scrollTop: 2,
            contains: (n) => nonOverflow.contains(n),
          },
          { ...expandedPinned, prevScrollTop: 180 },
        ),
      ).toBe(true);
      expect(
        shouldReconcileClampedAnchor(
          {
            clientHeight: 400,
            scrollHeight: 402,
            scrollTop: 2,
            contains: (n) => nonOverflow.contains(n),
          },
          { ...expandedPinned, prevScrollTop: 2 },
        ),
      ).toBe(true);
      expect(
        shouldReconcileClampedAnchor(
          {
            clientHeight: 400,
            scrollHeight: 402,
            scrollTop: 0,
            contains: (n) => nonOverflow.contains(n),
          },
          { ...expandedPinned, prevScrollTop: 2 },
          2,
        ),
      ).toBe(true);
      expect(
        shouldReconcileClampedAnchor(
          {
            clientHeight: 400,
            scrollHeight: 480,
            scrollTop: 80,
            contains: (n) => nonOverflow.contains(n),
          },
          { ...expandedPinned, prevScrollTop: 80 },
          180,
        ),
      ).toBe(true);
      expect(
        shouldReconcileClampedAnchor(
          {
            clientHeight: 400,
            scrollHeight: 480,
            scrollTop: 80,
            contains: (n) => nonOverflow.contains(n),
          },
          { ...expandedPinned, prevScrollTop: 40 },
          40,
        ),
      ).toBe(false);
      noScrollH = 400;

      // Hidden container (clientHeight === 0) never re-attaches.
      noClientH = 0;
      noScrollH = 0;
      expect(shouldReattachNonOverflowing(nonOverflow, expandedPinned)).toBe(false);
      noClientH = 400;
      noScrollH = 400;

      // Collapsing the disclosure (`aria-expanded="false"`) releases immediately even though
      // scrollHeight stayed equal to clientHeight.
      toggle.setAttribute('aria-expanded', 'false');
      expect(shouldReattachNonOverflowing(nonOverflow, expandedPinned)).toBe(true);

      // Disconnecting the toggle also releases immediately.
      toggle.setAttribute('aria-expanded', 'true');
      toggle.remove();
      expect(shouldReattachNonOverflowing(nonOverflow, expandedPinned)).toBe(true);

      // Spacer-only overflow (maxTop <= 2) must not report a pending upward scroll.
      expect(
        detectPendingUpwardScrollDelta({ clientHeight: 400, scrollHeight: 402, scrollTop: 0 }, 2),
      ).toBe(0);
      expect(
        detectPendingUpwardScrollDelta({ clientHeight: 400, scrollHeight: 500, scrollTop: 95 }, 100),
      ).toBe(5);
    } finally {
      nonOverflow.remove();
    }
  });

  it('does not read a keyboard-close clamp as an upward scroll', () => {
    const prev = { clientHeight: 307, scrollHeight: 888 };
    const el = { clientHeight: 701, scrollHeight: 1100, scrollTop: 187 };
    expect(detectPendingUpwardScrollDelta(el, 581)).toBe(212);
    expect(detectPendingUpwardScrollDelta(el, 581, prev)).toBe(0);
    expect(detectPendingUpwardScrollDelta({ ...el, scrollTop: 150 }, 581, prev)).toBe(249);
    expect(
      detectPendingUpwardScrollDelta({ ...el, clientHeight: 307, scrollTop: 579 }, 581, prev),
    ).toBe(2);
  });
});
