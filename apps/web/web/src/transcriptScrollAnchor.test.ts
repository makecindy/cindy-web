// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  advanceTranscriptScrollSnapshot,
  captureTranscriptScrollSnapshot,
  computeTranscriptAnchorShift,
  measureTranscriptAnchorShift,
  resolveTranscriptAnchorTargetTop,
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
});
