// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { listOutbox, putOutboxEntry } from '../../outbox';
import { useThreadSubmit, type UseThreadSubmitParams } from './useThreadSubmit';

const ID = 'dev-1::s-stop';

it.each([
  ['never sends a message stopped while its commands were still being read', ID],
  ['keeps a message waiting when another task is stopped', 'dev-1::s-other'],
])('%s', async (_name, stoppedId) => {
  const SCOPE = `global:${stoppedId}`;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let resolveText!: (value: { text: string }) => void;
  const onSend = vi.fn();
  const onStopped = vi.fn();
  const none = { current: new Set() };
  const params = {
    outboxScope: SCOPE,
    activeThread: { id: ID, executorId: 'dev-1', executorOnline: true, agentKind: 'codex' },
    activeThreadIdRef: { current: ID },
    accountScopeRef: { current: SCOPE },
    mountedRef: { current: true },
    modelQueue: {
      inFlightModelSwitchThreadsRef: none,
      queuedModelSwitchesRef: none,
      inFlightPermissionSwitchThreadsRef: none,
      queuedPermissionSwitchesRef: none,
    },
    draftBridge: { updatePendingSends: vi.fn() },
    acceptsInput: true,
    creationPending: false,
    waitingCount: 1,
    aborting: false,
    setAborting: vi.fn(),
    setSendError: vi.fn(),
    resolveSendPayload: () => new Promise((resolve) => (resolveText = resolve)),
    onAbort: async () => undefined,
    onSend,
    onStopped,
  } as unknown as UseThreadSubmitParams;
  putOutboxEntry(SCOPE, ID, {
    clientId: 'c1', state: 'waiting', createdAt: 1, text: '/review', attachments: [], deviceId: 'dev-1', reason: '',
  });
  let abort!: () => Promise<void>;
  function Harness({ id }: { id: string }) {
    params.activeThreadIdRef.current = id;
    abort = useThreadSubmit({ ...params, activeThread: { ...params.activeThread, id } }).handleAbort;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness id={ID} />));
  await vi.waitFor(() => expect(resolveText).toBeDefined());
  await act(async () => root.render(<Harness id={stoppedId} />));
  await act(async () => abort());
  await act(async () => resolveText({ text: '/review' }));
  const stopped = stoppedId === ID;
  await vi.waitFor(() => expect(listOutbox(SCOPE, ID)[0]?.state).toBe(stopped ? 'failed' : 'waiting'));
  expect(onStopped).toHaveBeenCalledTimes(stopped ? 1 : 0);
  expect(onSend).not.toHaveBeenCalled();
  act(() => root.unmount());
});
