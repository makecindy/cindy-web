// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { ForkThreadOptions, UnifiedThread } from '../types';
import { ForkSessionConfirmModal } from './ForkSessionModal';

vi.mock('./ModelPicker', () => ({
  ModelPicker: ({ onSelect }: { onSelect: (next: unknown) => void }) => (
    <button type="button" onClick={() => onSelect({ itemId: 'gpt', harness: 'codex', effort: 'high', speed: false })}>
      Pick GPT
    </button>
  ),
}));
vi.mock('../useRunnerModelCatalog', async () => {
  const item = {
    id: 'gpt',
    kind: 'builtin',
    providerId: 'openai',
    modelId: 'gpt',
    harnesses: [
      { id: 'codex', label: 'Codex', wireModelId: 'gpt-wire', efforts: ['high'], defaultEffort: 'high', supportsFastMode: false },
    ],
  };
  const catalog = { primaryItems: [item], otherItems: [], allItems: [item], hasPrimarySplit: false, availableAgents: [] };
  return { useRunnerModelCatalog: () => ({ catalog, runnerMeta: null, loading: false }) };
});

const THREAD = { id: 'dev::s1', executorId: 'dev', executorName: 'Laptop', executorOnline: true } as UnifiedThread;
const TARGET = { agentKind: 'codex', model: 'gpt-wire', providerId: 'openai', agentDeviceId: null, effort: 'high', fastMode: false };
const failure = (message: string, props: object) => Object.assign(new Error(message), props);
const gone = () => failure('[REMOTE_AGENT_UNAVAILABLE] gone', { code: 'PRECONDITION_FAILED', canHandOff: true, messageClientId: 'a1' });
const pending = (canHandOff = false) =>
  failure('unknown', { code: 'FORK_OUTCOME_UNKNOWN', requestId: 'r1', messageClientId: 'a1', canHandOff });

describe('ForkSessionConfirmModal', () => {
  let container: HTMLElement;
  let root: Root;
  const onClose = vi.fn();
  const onConfirm = vi.fn<(opts: ForkThreadOptions, stillWanted: () => boolean) => Promise<void>>();

  const show = (thread = THREAD) =>
    act(async () =>
      root.render(
        <I18nProvider initialLocale="en">
          <ForkSessionConfirmModal thread={thread} onClose={onClose} onConfirm={onConfirm} />
        </I18nProvider>,
      ),
    );
  const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === label);
  const click = (label: string) => act(async () => button(label)!.click());
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const asked = () => onConfirm.mock.calls.map(([opts]) => opts);

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    onClose.mockReset();
    onConfirm.mockReset().mockResolvedValue(undefined);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('hands the history to another model after it could not be continued', async () => {
    onConfirm.mockRejectedValueOnce(gone());
    await show();
    await click('Start new session');
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/agent that holds this history/);
    await click('Choose another model');
    expect(button('Start from chat history')!.disabled).toBe(true);
    await click('Pick GPT');
    onConfirm.mockRejectedValueOnce(failure('refused', { code: 'MODEL_SELECTION_UNAVAILABLE', canHandOff: true }));
    await click('Start from chat history');
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/this model/);
    expect(onClose).not.toHaveBeenCalled();
    await click('Start from chat history');
    const requestId = expect.any(String);
    expect(asked()).toEqual([
      { requestId },
      { requestId, target: TARGET, fromClientId: 'a1' },
      { requestId, target: TARGET, fromClientId: 'a1' },
    ]);
    expect(new Set(asked().map((opts) => opts.requestId)).size).toBe(3);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('offers no other model when the computer cannot do that or it would not help', async () => {
    onConfirm.mockRejectedValueOnce(failure('x', { code: 'NO_PRIOR_ASSISTANT', canHandOff: false }));
    await show();
    await click('Start new session');
    expect(button('Choose another model')).toBeUndefined();
    expect(button('Start new session')).toBeDefined();
  });

  it('keeps checking an unknown result and never forks again by itself', async () => {
    onConfirm.mockRejectedValueOnce(pending()).mockRejectedValueOnce(pending());
    await show();
    await click('Start new session');
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/Still checking/);
    expect(button('Start new session')).toBeUndefined();
    await wait(4000);
    expect(onClose).not.toHaveBeenCalled();
    await wait(4000);
    expect(asked().slice(1)).toEqual(Array(2).fill({ checkOnly: true, requestId: 'r1' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('checks as well when the answer got lost between two tabs', async () => {
    onConfirm.mockRejectedValueOnce(failure('Timed out', { code: 'RPC_TIMEOUT' }));
    await show();
    await click('Start new session');
    await wait(4000);
    expect(asked()[1]).toEqual({ checkOnly: true, requestId: asked()[0]!.requestId });
  });

  it('waits for the computer to come back, and stops while another model is chosen', async () => {
    onConfirm.mockRejectedValueOnce(pending(true));
    await show();
    await click('Start new session');
    await show({ ...THREAD, executorOnline: false });
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Laptop is offline');
    await wait(20_000);
    expect(asked()).toHaveLength(1);
    await show();
    onConfirm.mockReturnValueOnce(new Promise(() => undefined));
    await wait(4000);
    await click('Choose another model');
    // The check that was under way must not open its session over the choice.
    expect(onConfirm.mock.calls[1]![1]()).toBe(false);
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/may still appear/);
    await wait(20_000);
    expect(asked()).toHaveLength(2);
  });

  it('does not want a session any more that turns up after it was closed', async () => {
    onConfirm.mockRejectedValueOnce(pending());
    await show();
    await click('Start new session');
    let answer!: () => void;
    onConfirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await wait(4000);
    const stillWanted = onConfirm.mock.calls[1]![1];
    expect(stillWanted()).toBe(true);
    await click('Cancel');
    act(() => root.unmount());
    expect(stillWanted()).toBe(false);
    onClose.mockClear();
    await act(async () => answer());
    expect(onClose).not.toHaveBeenCalled();
    root = createRoot(container);
  });
});
