import { vi } from 'vitest';

export const DEFAULT_TOUCH_BUTTON_RECT: DOMRect = {
  left: 0,
  top: 0,
  right: 34,
  bottom: 34,
  width: 34,
  height: 34,
  x: 0,
  y: 0,
  toJSON: () => ({}),
};

export interface TouchTapPoint {
  identifier?: number;
  clientX?: number;
  clientY?: number;
}

export function stubTouchButtonRect(
  el: HTMLElement,
  rect: DOMRect = DEFAULT_TOUCH_BUTTON_RECT,
) {
  return vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect);
}

export function makeTouchTapEvent(
  type: 'touchstart' | 'touchend',
  point: TouchTapPoint = {},
): Event {
  const resolved = {
    identifier: point.identifier ?? 1,
    clientX: point.clientX ?? 16,
    clientY: point.clientY ?? 16,
  };
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const list = Object.assign([resolved], {
    item: (index: number) => (index === 0 ? resolved : null),
  });
  const empty = Object.assign([], { item: () => null });
  Object.defineProperty(ev, 'touches', { value: type === 'touchstart' ? list : empty });
  Object.defineProperty(ev, 'changedTouches', { value: list });
  return ev;
}

export function dispatchTouchTap(target: HTMLElement, point: TouchTapPoint = {}): Event {
  target.dispatchEvent(makeTouchTapEvent('touchstart', point));
  const endEv = makeTouchTapEvent('touchend', point);
  target.dispatchEvent(endEv);
  return endEv;
}
