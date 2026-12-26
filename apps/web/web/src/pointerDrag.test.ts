// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { trackPointerDrag } from './pointerDrag';

function send(type: string, pointerId: number) {
  window.dispatchEvent(Object.assign(new Event(type), { pointerId }));
}

describe('trackPointerDrag', () => {
  it.each([
    ['pointerup', true],
    ['pointercancel', false],
  ])('ends once on %s with committed=%s and ignores other pointers', (type, committed) => {
    const onMove = vi.fn();
    const onEnd = vi.fn();
    trackPointerDrag(1, onMove, onEnd);
    send('pointermove', 2);
    send('pointercancel', 2);
    send('pointerup', 2);
    expect(onEnd).not.toHaveBeenCalled();
    send('pointermove', 1);
    send(type, 1);
    send('pointermove', 1);
    send('pointerup', 1);
    send('pointercancel', 1);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onEnd.mock.calls).toEqual([[committed]]);
  });

  it.each([
    ['a move without a pressed button', () => window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, buttons: 0 }))],
    ['the window losing focus', () => window.dispatchEvent(new Event('blur'))],
  ])('cancels once on %s', (_name, interrupt) => {
    const onMove = vi.fn();
    const onEnd = vi.fn();
    trackPointerDrag(1, onMove, onEnd);
    interrupt();
    interrupt();
    send('pointerup', 1);
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd.mock.calls).toEqual([[false]]);
  });
});
