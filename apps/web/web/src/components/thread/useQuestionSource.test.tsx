// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { buildTranscriptItems } from '../../transcriptModel';
import type { PendingInteractionEntry, RawMessage } from '../../types';
import { useQuestionSource } from './useQuestionSource';

const row = (clientId: string, role: string, content: unknown): RawMessage => ({ id: clientId, clientId, role, content });
const LOADED = [row('u9', 'user', 'Next'), row('a9', 'assistant', 'Done.')];
const AROUND = [
  row('u1', 'user', 'Go'),
  row('a1', 'assistant', 'Two options exist.'),
  row('ask-1', 'ask_user', JSON.stringify({ requestId: 'q', status: 'pending', questions: [{ question: 'Which?' }] })),
];
const waiting = (requestId: string, persistId?: string): PendingInteractionEntry => ({
  ...(persistId ? { persistId } : {}),
  request: { kind: 'ask_user_question', requestId, delivery: 'async', questions: [{ question: 'Which?' }] },
});

describe('useQuestionSource', () => {
  let root: Root;
  let show: (() => void) | undefined;
  const onShow = vi.fn();
  const onNotFound = vi.fn();

  function Harness(props: { threadId?: string; entry?: PendingInteractionEntry; online?: boolean; canLoadOlder?: boolean }) {
    show = useQuestionSource({
      threadId: props.threadId ?? 'dev::t1',
      online: props.online ?? true,
      entry: props.entry ?? waiting('q', 'ask-1'),
      messages: LOADED,
      transcriptItems: buildTranscriptItems(LOADED, null, false),
      canLoadOlder: props.canLoadOlder ?? true,
      onShow,
      onNotFound,
    });
    return null;
  }
  const render = (props: Parameters<typeof Harness>[0] = {}) => act(async () => root.render(<Harness {...props} />));
  const press = () => act(async () => show?.());

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(document.createElement('div'));
    onShow.mockReset();
    onNotFound.mockReset();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  });

  it('finds the message before a question that is not loaded', async () => {
    const read = vi.spyOn(api, 'getMessagesAroundClientId').mockResolvedValue(AROUND);
    await render();
    await press();
    expect(read).toHaveBeenCalledWith('dev::t1', 'ask-1', expect.any(Number));
    expect(onShow).toHaveBeenCalledWith('a1');
    expect(onNotFound).not.toHaveBeenCalled();
  });

  it('reads further back when only tool steps surround the question', async () => {
    const steps = Array.from({ length: 3 }, (_, i) => row(`tool-${i}`, 'tool_use', { name: 'Bash', input: {} }));
    const read = vi
      .spyOn(api, 'getMessagesAroundClientId')
      .mockResolvedValueOnce([...steps.slice(1), AROUND[2]!])
      .mockResolvedValueOnce([AROUND[0]!, AROUND[1]!, ...steps, AROUND[2]!]);
    await render();
    await press();
    expect(read).toHaveBeenLastCalledWith('dev::t1', 'tool-1', expect.any(Number));
    expect(onShow).toHaveBeenCalledWith('a1');
    expect(onNotFound).not.toHaveBeenCalled();
  });

  it('does not call the message missing when it stops before the start of the task', async () => {
    let n = 1000;
    const step = () => row(`tool-${(n -= 1)}`, 'tool_use', { name: 'Bash', input: {} });
    vi.spyOn(api, 'getMessagesAroundClientId').mockImplementation(async (_threadId, clientId) =>
      clientId === 'ask-1' ? [step(), AROUND[2]!] : [step(), row(clientId, 'tool_use', { name: 'Bash', input: {} })],
    );
    await render();
    await press();
    expect(onNotFound).toHaveBeenLastCalledWith('failed');
  });

  it('offers nothing when the question cannot be read', async () => {
    await render({ online: false });
    expect(show).toBeUndefined();
    await render({ canLoadOlder: false });
    expect(show).toBeUndefined();
    await render({ entry: waiting('q') });
    expect(show).toBeUndefined();
  });

  it('says so when the message is gone or the read fails', async () => {
    const read = vi.spyOn(api, 'getMessagesAroundClientId').mockResolvedValueOnce([]);
    await render();
    await press();
    expect(onNotFound).toHaveBeenLastCalledWith('exhausted');
    read.mockRejectedValueOnce(new Error('timeout'));
    await press();
    expect(onNotFound).toHaveBeenLastCalledWith('failed');
  });

  it('drops a late result after the task or the question changed', async () => {
    for (const next of [{ threadId: 'dev::t2' }, { entry: waiting('q2', 'ask-2') }]) {
      let finish!: (rows: RawMessage[]) => void;
      vi.spyOn(api, 'getMessagesAroundClientId').mockReturnValue(new Promise((resolve) => (finish = resolve)));
      await render();
      await press();
      await press();
      expect(api.getMessagesAroundClientId).toHaveBeenCalledTimes(1);
      await render(next);
      await act(async () => finish(AROUND));
      vi.restoreAllMocks();
    }
    expect(onShow).not.toHaveBeenCalled();
    expect(onNotFound).not.toHaveBeenCalled();
  });
});
