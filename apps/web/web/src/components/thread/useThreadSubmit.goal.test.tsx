// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from '../../api';
import { listOutbox, putOutboxEntry } from '../../outbox';
import { useThreadSubmit, type UseThreadSubmitParams } from './useThreadSubmit';

const SCOPE = 'global:u1';
const ID = 'dev-1::s-1';

it('sends an unsent goal of the open task as a goal, not as a message', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(api, 'getThreadGoal').mockResolvedValue({ supported: true, goal: null });
  const setGoal = vi.spyOn(api, 'setThreadGoal').mockResolvedValue(undefined);
  const nameTask = vi.spyOn(api, 'nameGoalTask').mockResolvedValue(undefined);
  const onSend = vi.fn();
  const none = { current: new Set() };
  const params = {
    outboxScope: SCOPE,
    activeThread: { id: ID, executorId: 'dev-1', agentKind: 'codex' },
    activeThreadIdRef: { current: ID },
    accountScopeRef: { current: SCOPE },
    mountedRef: { current: true },
    modelQueue: {
      inFlightModelSwitchThreadsRef: none,
      queuedModelSwitchesRef: none,
      inFlightPermissionSwitchThreadsRef: none,
      queuedPermissionSwitchesRef: none,
    },
    acceptsInput: true,
    creationPending: false,
    waitingCount: 1,
    aborting: false,
    onSend,
  } as unknown as UseThreadSubmitParams;
  putOutboxEntry(SCOPE, ID, {
    clientId: 'c1', state: 'waiting', createdAt: 1, text: 'Make every test pass', attachments: [],
    deviceId: 'dev-1', reason: '', goal: { maxTurns: 25 },
  });
  function Harness() {
    useThreadSubmit(params);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  await vi.waitFor(() => expect(listOutbox(SCOPE, ID)).toEqual([]));
  expect(setGoal).toHaveBeenCalledWith(ID, 'Make every test pass', 25);
  expect(nameTask).toHaveBeenCalledWith(ID, 'Make every test pass', 'codex');
  expect(onSend).not.toHaveBeenCalled();
  act(() => root.unmount());
});
