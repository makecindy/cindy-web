// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { I18nProvider } from '../../i18n';
import { DeleteRunDialog } from './DeleteRunDialog';

describe('DeleteRunDialog', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function confirmDelete(failure: Error) {
    const onDeleted = vi.fn();
    vi.spyOn(api, 'deleteScheduleRun').mockRejectedValue(failure);
    await act(async () =>
      root.render(
        <I18nProvider>
          <DeleteRunDialog executorId="dev-a" runId="run-1" summary="Done" onClose={() => {}} onDeleted={onDeleted} />
        </I18nProvider>,
      ),
    );
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent);
    await act(async () => buttons.at(-1)!.click());
    return onDeleted;
  }

  it('treats a run that is already gone as deleted', async () => {
    expect(await confirmDelete(new Error('Schedule run not found: run-1'))).toHaveBeenCalledWith('run-1');
  });

  it('keeps the run when deleting fails', async () => {
    expect(await confirmDelete(new Error('database is locked'))).not.toHaveBeenCalled();
    expect(document.querySelector('.nara-confirm-dialog-body')?.textContent).not.toBe('Done');
  });
});
