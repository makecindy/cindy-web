// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAccountCaches } from '../accountCacheReset';
import { I18nProvider } from '../i18n';
import { SubagentComposer } from './SubagentComposer';
import { parseSubagentRunDetail, type SubagentRunDetail } from './subagentModel';

const { controlSubagent } = vi.hoisted(() => ({ controlSubagent: vi.fn() }));
vi.mock('../api', () => ({ api: { controlSubagent } }));

const THREAD = 'dev::s1';
const detail = (patch: Record<string, unknown> = {}): SubagentRunDetail =>
  parseSubagentRunDetail({
    supported: true,
    run: {
      id: 'r1',
      provider: 'pi',
      logicalAgentId: 'task-1',
      parentToolUseId: 'call-1',
      status: 'running',
      startedAt: 1,
      capabilities: { resume: true, steer: true, stop: true },
      children: [{ id: 'c1', role: 'reader', status: 'running' }],
      ...patch,
    },
  }).run!;
const hostError = (code: string, message: string) =>
  Object.assign(new Error(`[IPC_ERROR] [${code}] ${message}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });

let host: HTMLDivElement;
let root: Root;
const onSettled = vi.fn();
const render = (run: SubagentRunDetail, props: { online?: boolean; parentIsPi?: boolean } = {}) =>
  act(async () =>
    root.render(
      <I18nProvider>
        <SubagentComposer
          threadId={THREAD}
          run={run}
          online={props.online ?? true}
          parentIsPi={props.parentIsPi ?? true}
          onSettled={onSettled}
        />
      </I18nProvider>,
    ),
  );
const box = () => host.querySelector('textarea')!;
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
  );
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
const pick = (id: string) =>
  act(async () => {
    const select = host.querySelector('select')!;
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
const click = (name: string) => act(async () => button(name)!.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  controlSubagent.mockReset().mockResolvedValue(true);
  onSettled.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearAccountCaches();
});

it('queues, steers and stops the subagent, and empties the field once it was taken', async () => {
  await render(detail());
  await type(' also check Windows ');
  await click('Queue as a follow-up');
  expect(controlSubagent).toHaveBeenLastCalledWith(THREAD, {
    taskId: 'call-1',
    action: 'follow_up',
    message: 'also check Windows',
    childId: 'c1',
  });
  expect(box().value).toBe('');
  expect(onSettled).toHaveBeenCalledTimes(1);

  await type('look at the log first');
  await click('Steer after the current tools');
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ action: 'steer' });
  await type('kept');
  await click('Stop subagent');
  expect(controlSubagent.mock.lastCall![1]).toEqual({ taskId: 'call-1', action: 'stop', childId: 'c1' });
  expect(box().value).toBe('kept');
});

it('keeps the text and tells why when the computer refuses', async () => {
  controlSubagent.mockRejectedValueOnce(hostError('PRECONDITION_FAILED', 'Control it from that window.'));
  await render(detail());
  await type('go on');
  await click('Queue as a follow-up');
  expect(box().value).toBe('go on');
  expect(host.querySelector('[role=alert]')!.textContent).toBe(
    'That didn’t work. Control it from that window.',
  );
  controlSubagent.mockRejectedValueOnce(
    hostError(
      'PRECONDITION_FAILED',
      'This Subagent run belongs to another running Cindy instance. Control it from that window.',
    ),
  );
  await click('Queue as a follow-up');
  expect(host.querySelector('[role=alert]')!.textContent).toBe(
    'Another Cindy window on that computer runs this subagent. Control it there.',
  );
  // Nothing arrived, so the same text can be sent straight away.
  await click('Queue as a follow-up');
  expect(controlSubagent).toHaveBeenCalledTimes(3);
  expect(box().value).toBe('');
});

it.each([
  ['a lost answer', () => Promise.reject(Object.assign(new Error('x'), { code: 'INVOKE_TIMEOUT', inFlight: true }))],
  ['a subagent that did not react in time', () => Promise.resolve(false)],
])('sends the same text again only on request after %s', async (_name, answer) => {
  controlSubagent.mockImplementationOnce(answer);
  await render(detail());
  await type('once');
  await click('Steer after the current tools');
  expect(host.textContent).toContain('Check the conversation');
  expect(box().value).toBe('once');
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  expect(button('Steer after the current tools')!.disabled).toBe(true);
  await act(async () => {
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
  });
  // The pane was closed and opened again.
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(detail());
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  expect(controlSubagent).toHaveBeenCalledTimes(1);

  // A second try that is refused says nothing about the first one.
  controlSubagent.mockRejectedValueOnce(hostError('PRECONDITION_FAILED', 'no'));
  await click('Send again');
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ action: 'steer', message: 'once' });
  expect(host.querySelector('[role=alert]')!.textContent).toContain('Check the conversation');
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  // Meanwhile the subagent got another id.
  const child = { id: 'c2', identityAliases: ['c1'], role: 'reader', status: 'running' };
  await render(detail({ children: [child] }));
  await click('Send again');
  expect(box().value).toBe('');
  await type('once');
  expect(button('Queue as a follow-up')!.disabled).toBe(false);
});

it('does not send twice while a request is under way, even from a pane opened again', async () => {
  let settle = (_taken: boolean) => {};
  controlSubagent.mockImplementationOnce(() => new Promise((resolve) => (settle = resolve)));
  await render(detail());
  await type('slow');
  await click('Queue as a follow-up');
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(detail());
  expect(box().readOnly).toBe(true);
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  await act(async () => settle(true));
  expect(box().value).toBe('');
});

it('continues a finished run only from a loaded Pi task', async () => {
  const done = detail({ status: 'completed', children: [{ id: 'c1', role: 'r', status: 'completed' }] });
  await render(done, { parentIsPi: false });
  expect(host.innerHTML).toBe('');
  await render(done);
  expect(button('Stop subagent')).toBeUndefined();
  await type('and now the rest');
  await click('Continue with this message');
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ action: 'resume' });
});

it('keeps the picked subagent when it finishes, instead of writing to all of them', async () => {
  const children = (status: string) => [
    { id: 'a', role: 'r', title: 'Mac', status },
    { id: 'b', role: 'r', title: 'Windows', status: 'running' },
  ];
  await render(detail({ children: children('running') }));
  await pick('a');
  await type('only for you');
  await render(detail({ children: children('completed') }));
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  expect(box().value).toBe('only for you');
  expect(host.textContent).toContain('No longer takes messages.');
  // Continuing gives a subagent another id.
  await render(detail({ children: [{ id: 'a2', identityAliases: ['a'], role: 'r', title: 'Mac', status: 'running' }, children('')[1]] }));
  await click('Queue as a follow-up');
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ childId: 'a2' });
  await pick('');
  await type('for all');
  await click('Queue as a follow-up');
  expect(controlSubagent.mock.lastCall![1]).not.toHaveProperty('childId');
});

it('repeats an unconfirmed message only for the same subagent and action', async () => {
  const children = [
    { id: 'a', role: 'r', title: 'Mac', status: 'running' },
    { id: 'b', role: 'r', title: 'Windows', status: 'running' },
  ];
  controlSubagent.mockResolvedValueOnce(false);
  await render(detail({ children }));
  await pick('a');
  await type('check');
  await click('Queue as a follow-up');
  // Another subagent did not get it.
  await pick('b');
  expect(host.textContent).not.toContain('Check the conversation');
  controlSubagent.mockResolvedValueOnce(false);
  await click('Queue as a follow-up');
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ childId: 'b' });
  // What happened there says nothing about the first one.
  await pick('a');
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  // All of them include the first one, so this takes a second, explicit step.
  await pick('');
  expect(host.textContent).toContain('Check the conversation');
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  expect(button('Send again')).toBeUndefined();
  expect(host.querySelector('.nara-agent-retry')!.textContent).toBe('Queue as a follow-up');
  await pick('a');
  expect(button('Send again')).toBeDefined();
  await render(detail({ status: 'completed', children: children.map((c) => ({ ...c, status: 'completed' })) }));
  expect(host.textContent).toContain('Check the conversation');
  expect(button('Send again')).toBeUndefined();
  expect(button('Continue with this message')!.disabled).toBe(true);
  await act(async () => host.querySelector<HTMLButtonElement>('.nara-agent-retry')!.click());
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ action: 'resume', childId: 'a' });
});

it('lets the user pick again when the picked subagent is gone from a finished run', async () => {
  const child = (id: string) => ({ id, role: 'r', title: id, status: 'completed' });
  await render(detail({ status: 'completed', children: [child('a'), child('b')] }));
  await pick('a');
  await render(detail({ status: 'completed', children: [child('b')] }));
  expect(host.querySelector('select')!.value).toBe('gone');
  await pick('b');
  await type('go on');
  await click('Continue with this message');
  expect(controlSubagent.mock.lastCall![1]).toMatchObject({ action: 'resume', childId: 'b' });
});

it('can stop a running run although its only subagent is not reported as running yet', async () => {
  await render(detail({ children: [{ id: 'c1', role: 'r', status: 'unknown' }] }));
  await click('Stop subagent');
  expect(controlSubagent).toHaveBeenCalledTimes(1);
});

it('tells subagents apart that have no title of their own', async () => {
  await render(
    detail({
      children: [
        { id: 'a', role: 'reader', status: 'running', task: 'Read the logs' },
        { id: 'b', role: 'reader', status: 'running', task: 'Same task' },
        { id: 'c', role: 'reader', status: 'running', task: 'Same task' },
      ],
    }),
  );
  expect([...host.querySelectorAll('option')].slice(1).map((option) => option.textContent)).toEqual([
    'Read the logs',
    '2. Same task',
    '3. Same task',
  ]);
});

it('sends nothing offline, and says when the computer is too old', async () => {
  await render(detail(), { online: false });
  await type('later');
  expect(button('Queue as a follow-up')!.disabled).toBe(true);
  await render(detail());
  controlSubagent.mockRejectedValueOnce(
    Object.assign(new Error('[CHANNEL_NOT_ALLOWED] x'), { code: 'CHANNEL_NOT_ALLOWED' }),
  );
  await click('Queue as a follow-up');
  expect(host.textContent).toContain('Update Cindy');
  expect(box().value).toBe('later');
});

it('offers no steering once the result is ready, and never controls other providers', async () => {
  await render(detail({ children: [{ id: 'c1', role: 'r', status: 'running', resultReady: true }] }));
  expect(button('Steer after the current tools')).toBeUndefined();
  expect(button('Queue as a follow-up')).toBeDefined();
  const ready = { role: 'r', status: 'running', resultReady: true };
  await render(detail({ children: [{ ...ready, id: 'a' }, { ...ready, id: 'b' }] }));
  expect(button('Steer after the current tools')).toBeUndefined();
  await render(detail({ provider: 'codex' }));
  expect(host.innerHTML).toBe('');
});

it('forgets everything when the account changes, also what an old request answers', async () => {
  let settle = (_taken: boolean) => {};
  controlSubagent.mockImplementationOnce(() => new Promise((resolve) => (settle = resolve)));
  await render(detail());
  await type('mine');
  await click('Queue as a follow-up');
  await act(async () => clearAccountCaches());
  await type('theirs');
  await act(async () => settle(true));
  expect(box().value).toBe('theirs');
});
