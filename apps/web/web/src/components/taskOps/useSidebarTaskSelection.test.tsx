// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useEscapeToStop } from './useSidebarTaskSelection';

it('leaves Escape to an input method that is composing', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const stop = vi.fn();
  function Harness() {
    useEscapeToStop(true, stop);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  const press = (init: KeyboardEventInit) =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }));
  press({ keyCode: 229 });
  press({ isComposing: true });
  expect(stop).not.toHaveBeenCalled();
  press({});
  expect(stop).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
