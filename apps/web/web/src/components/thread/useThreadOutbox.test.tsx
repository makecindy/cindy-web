// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const discardUploadedAttachment = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../api', () => ({ api: { discardUploadedAttachment } }));

import { listOutbox } from '../../outbox';
import { holdMessage, withConversationLock } from '../../outboxRunner';
import { useThreadOutboxActions, type OutboxActions } from './useThreadOutbox';

const SCOPE = 'cache::scope';
const ID = 'dev::s1';
let root: Root;
let actions: OutboxActions;

function Harness() {
  actions = useThreadOutboxActions({
    outboxScope: SCOPE,
    accountScope: SCOPE,
    activeThread: { id: ID, executorId: 'dev' },
  } as unknown as Parameters<typeof useThreadOutboxActions>[0]);
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('leaves a message alone that was sent after its row was drawn', async () => {
  await act(async () => root.render(<Harness />));
  const held = holdMessage(SCOPE, ID, { clientId: 'c1', text: 'new', deviceId: 'dev' }, []);
  const drawn = listOutbox(SCOPE, ID)[0]!;
  held!.send();
  actions.discard(drawn);
  await Promise.resolve();
  expect(listOutbox(SCOPE, ID)).toMatchObject([{ state: 'waiting', text: 'new' }]);
});

it('leaves a message alone while another tab still rewinds for it', async () => {
  let busy = false;
  const request = async (_name: string, ...args: unknown[]) => {
    const run = args.at(-1) as (lock: object | null) => unknown;
    if (args.length > 1) return run(busy ? null : {});
    busy = true;
    return Promise.resolve(run({})).finally(() => (busy = false));
  };
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: { request } }));
  await act(async () => root.render(<Harness />));
  const uploaded = { id: 'f', name: 'f.png', path: 'oss/f.png', ext: '.png', size: 1, sha256: '', category: 'image' };
  await withConversationLock(SCOPE, ID, async () => {
    holdMessage(SCOPE, ID, { clientId: 'c1', text: 'new', deviceId: 'dev' }, [
      { file: null, uploaded: uploaded as never },
    ]);
    actions.discard(listOutbox(SCOPE, ID)[0]!);
    actions.resend(listOutbox(SCOPE, ID)[0]!);
    await Promise.resolve();
  });
  expect(listOutbox(SCOPE, ID)).toMatchObject([{ state: 'failed' }]);
  expect(discardUploadedAttachment).not.toHaveBeenCalled();

  actions.discard(listOutbox(SCOPE, ID)[0]!);
  await Promise.resolve();
  expect(listOutbox(SCOPE, ID)).toEqual([]);
  expect(discardUploadedAttachment).toHaveBeenCalledOnce();
});
