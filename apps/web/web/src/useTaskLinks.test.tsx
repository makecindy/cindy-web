// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { api } from './api';
import { TaskLinkStrip } from './components/TaskLinkStrip';
import { I18nProvider } from './i18n';
import { KnownThreadLookupContext, SessionDeviceLookupContext } from './messageLinks';
import type { TaskLinkPreview } from './net/taskReferences';
import type { UnifiedThread } from './types';
import { useTaskLinks, type TaskLinksControl } from './useTaskLinks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const link = (id: string) => `cindy://session/${id}?message=m-1&device=dev-2`;
const known = (id: string, executorOnline: boolean) =>
  ({ id: `dev-2::${id}`, sessionId: id, executorId: 'dev-2', executorOnline, title: `Known ${id}` }) as UnifiedThread;

describe('task links in the composer', () => {
  let container: HTMLDivElement;
  let root: Root;
  let control: TaskLinksControl;
  let threads: UnifiedThread[];
  let answers: Record<string, TaskLinkPreview>;
  const preview = vi.spyOn(api, 'previewTaskLink');

  function Composer({ text, deviceId = 'dev-1' }: { text: string; deviceId?: string }) {
    control = useTaskLinks(text, { deviceId, online: true });
    return <TaskLinkStrip items={control.items} />;
  }
  const write = async (text: string, deviceId?: string) => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <KnownThreadLookupContext.Provider value={(id) => threads.find((thread) => thread.id === id)}>
            <SessionDeviceLookupContext.Provider value={(id) => threads.find((thread) => thread.sessionId === id)?.executorId}>
              <Composer text={text} deviceId={deviceId} />
            </SessionDeviceLookupContext.Provider>
          </KnownThreadLookupContext.Provider>
        </I18nProvider>,
      );
    });
  };
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));
  const chips = () => [...container.querySelectorAll('[role=listitem]')].map((chip) => chip.getAttribute('title'));
  const goingAlong = (text: string) =>
    control.prepare(text).taskReferences?.map(({ sessionId }) => sessionId) ?? [];

  beforeEach(() => {
    vi.useFakeTimers();
    threads = [];
    answers = {};
    preview.mockReset();
    preview.mockImplementation(
      async (_target, { sessionId }) => answers[sessionId] ?? { title: `Task ${sessionId}`, state: 'ready' },
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('names a linked task before it is read, then says what goes along', async () => {
    await write(`${link('a')} and cindy://session/b?device=dev-2`);
    expect(chips()).toEqual(['a · Checking…', 'b · Checking…']);
    await settle();
    expect(chips()).toEqual(['Task a · Message goes along', 'Task b · Sent as a link']);
    expect(goingAlong(`${link('a')} and cindy://session/b?device=dev-2`)).toEqual(['a']);
  });

  it('writes down which computer it read an unlisted task from', async () => {
    const elsewhere = 'cindy://session/new?message=m-2&device=dev-2';
    const text = `${elsewhere} cindy://session/new?message=m-1 cindy://session/other`;
    await write(text);
    await settle();
    expect(control.prepare(text)).toEqual({
      text: `${elsewhere} cindy://session/new?message=m-1&device=dev-1 cindy://session/other`,
      taskReferences: [
        { sessionId: 'new', messageClientId: 'm-2', deviceId: 'dev-2' },
        { sessionId: 'new', messageClientId: 'm-1', deviceId: 'dev-1' },
      ],
    });
  });

  it('sends along only what it said it would', async () => {
    answers = {
      gone: { title: null, state: 'missing' },
      refused: { title: 'Refused', state: 'unreadable' },
      old: { title: 'Old', state: 'outdated' },
    };
    const text = ['a', 'gone', 'refused', 'old'].map(link).join(' ');
    await write(text);
    await settle();
    expect(goingAlong(text)).toEqual(['a']);
    expect(goingAlong(`${text} ${link('unseen')}`)).toEqual(['a']);
  });

  it('keeps a message whose computer is offline, for when it is back', async () => {
    threads = [known('away', false)];
    await write(link('away'));
    expect(chips()).toEqual(['Known away · Computer offline, may stay just a link']);
    expect(preview).not.toHaveBeenCalled();
    expect(goingAlong(link('away'))).toEqual(['away']);
    threads = [known('away', true)];
    await write(link('away'));
    await settle();
    expect(chips()).toEqual(['Known away · Message goes along']);
  });

  it('asks again about a link that is put back', async () => {
    const gone: TaskLinkPreview = { title: null, state: 'missing' };
    for (const [answer, chip] of [
      [gone, 'a · Not found, link only'],
      [undefined, 'Task a · Message goes along'],
      [gone, 'a · Not found, link only'],
    ] as const) {
      answers = answer ? { a: answer } : {};
      await write(link('a'));
      await settle();
      expect(chips()).toEqual([chip]);
      await write('');
    }
  });

  it('notices when a message it could not read becomes available', async () => {
    answers = { late: { title: null, state: 'missing' } };
    await write(`${link('late')} ${link('a')}`);
    await settle();
    expect(goingAlong(link('late'))).toEqual([]);
    const later = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await later();
    expect(preview).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
    await later();
    expect(preview).toHaveBeenCalledTimes(3);
    answers = {};
    await later();
    expect(goingAlong(link('late'))).toEqual(['late']);
    await later();
    expect(preview).toHaveBeenCalledTimes(4);
  });

  it('comes back to every link it could not read, a few at a time', async () => {
    const ids = Array.from({ length: 10 }, (_, index) => `t-${index}`);
    answers = Object.fromEntries(ids.map((id) => [id, { title: null, state: 'missing' }]));
    await write(ids.map((id) => `cindy://session/${id}?device=dev-2`).join(' '));
    await settle();
    await settle();
    preview.mockClear();
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(preview.mock.calls.map(([, { sessionId }]) => sessionId)).toEqual(ids);
  });

  it('takes eight messages at most, and says so', async () => {
    const text = Array.from({ length: 9 }, (_, index) => link(`t${index}`)).join(' ');
    await write(text);
    await settle();
    expect(chips().at(-1)).toBe('t8 · Only 8 messages go along, link only');
    expect(goingAlong(text)).toHaveLength(8);
  });

  it('asks about a long list of tasks a few at a time', async () => {
    const answered: Array<(preview: TaskLinkPreview) => void> = [];
    preview.mockImplementation(() => new Promise((resolve) => answered.push(resolve)));
    await write(Array.from({ length: 20 }, (_, index) => `cindy://session/t${index}`).join(' '));
    await settle();
    expect(answered).toHaveLength(8);
    answered[0]!({ title: 'First', state: 'ready' });
    await settle();
    await settle();
    expect(answered).toHaveLength(9);
  });

  it('leaves out a message whose computer has a longer name than others accept', async () => {
    const text = `cindy://session/s?message=m&device=${'d'.repeat(257)}`;
    await write(text);
    await settle();
    expect(chips()).toEqual(['s · Cannot be read, link only']);
    expect(goingAlong(text)).toEqual([]);
  });

  it('takes nothing into a shared task', async () => {
    await write(link('a'), sharedTaskHostPeer('share-1', 'dev-1'));
    await settle();
    expect(chips()).toEqual(['a · Shared task, link only']);
    expect(preview).not.toHaveBeenCalled();
    expect(goingAlong(link('a'))).toEqual([]);
  });
});
