// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { OrcaAssignmentFailure } from '../orcaAssignment';
import { OrcaAssignTaskModal } from './OrcaAssignTaskModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('OrcaAssignTaskModal', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onAssign = vi.fn<(task: string) => Promise<OrcaAssignmentFailure | null>>();
  const onClose = vi.fn();
  const onToast = vi.fn();

  const show = (props: Partial<Parameters<typeof OrcaAssignTaskModal>[0]> = {}) =>
    act(() =>
      root.render(
        <I18nProvider initialLocale="en">
          <OrcaAssignTaskModal
            workerName="Review #backend"
            unsettled={null}
            busyWorker={false}
            unavailable={null}
            onAssign={onAssign}
            onClose={onClose}
            onToast={onToast}
            {...props}
          />
        </I18nProvider>,
      ),
    );
  const input = () => container.querySelector('textarea')!;
  const send = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const alert = () => container.querySelector('[role="alert"]')?.textContent;
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), text);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });

  beforeEach(() => {
    onAssign.mockReset().mockResolvedValue(null);
    onClose.mockReset();
    onToast.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('sends the task once and closes when it arrived', async () => {
    let answer!: (failure: null) => void;
    onAssign.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show();
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(
      'Assign task · Review #backend',
    );
    expect(send().disabled).toBe(true);
    type('  Check the tests \n');
    act(() => send().click());
    act(() => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    });
    expect(send().disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => answer(null));
    expect(onAssign).toHaveBeenCalledExactlyOnceWith('Check the tests');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the text and says why the computer refused', async () => {
    onAssign.mockResolvedValueOnce({ kind: 'failed', reason: '[IPC_ERROR] [INTERNAL] no sign-in' });
    show();
    type('Check the tests');
    await act(async () => send().click());
    expect(alert()).toBe("Couldn't assign the task to Review #backend. no sign-in");
    expect(input().value).toBe('Check the tests');
    expect(send().disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('goes on with a task whose fate is unknown', async () => {
    show({ unsettled: { task: 'Check the tests', unconfirmed: true } });
    expect(input().value).toBe('Check the tests');
    expect(alert()).toContain("Couldn't confirm that the task reached Review #backend");
    await act(async () => send().click());
    expect(onAssign).toHaveBeenCalledExactlyOnceWith('Check the tests');
  });

  it('reports a failure that comes after the dialog is gone', async () => {
    let answer!: (failure: OrcaAssignmentFailure) => void;
    onAssign.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show();
    type('Check the tests');
    act(() => send().click());
    act(() => root.render(null));
    await act(async () => answer({ kind: 'gone' }));
    expect(onToast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('no longer exists'), 'error');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says when the task has to wait, and holds it while the computer is away', () => {
    show({ busyWorker: true });
    expect(container.textContent).toContain('the task waits in its queue');
    type('Check the tests');
    show({ unavailable: 'Mini · Unreachable' });
    expect(container.textContent).toContain('Mini · Unreachable');
    expect(send().disabled).toBe(true);
    expect(input().value).toBe('Check the tests');
  });
});
