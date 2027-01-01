// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { listOutbox, putOutboxEntry, removeOutboxEntries, updateOutboxEntry } from '../../outbox';
import { OutboxGoalDialog } from './OutboxGoal';

const SCOPE = 'cache::scope';
const ID = 'dev::s1';
const entry = {
  clientId: 'c1',
  state: 'failed' as const,
  createdAt: 1,
  text: 'Make every test pass',
  attachments: [],
  deviceId: 'dev',
  reason: 'busy',
  goal: { maxTurns: 10 },
};
let root: Root;
const onGone = vi.fn();
const onConflict = vi.fn();
const onClose = vi.fn();
const save = async () => {
  await act(async () =>
    root.render(
      <I18nProvider>
        <OutboxGoalDialog scope={SCOPE} threadId={ID} entry={entry} onGone={onGone} onConflict={onConflict} onClose={onClose} />
      </I18nProvider>,
    ),
  );
  const chip = [...document.querySelectorAll<HTMLElement>('[role=radio]')].find((item) => item.textContent === '25');
  await act(async () => chip!.click());
  return () => act(async () => document.querySelector<HTMLElement>('.nara-btn-primary')!.click());
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  onGone.mockReset();
  onConflict.mockReset();
  onClose.mockReset();
  root = createRoot(document.createElement('div'));
  putOutboxEntry(SCOPE, ID, entry);
});
afterEach(() => act(() => root.unmount()));

it('sends an unsent goal again with the edited limit, remembering what it may replace', async () => {
  await (await save())();
  expect(listOutbox(SCOPE, ID)).toMatchObject([
    { state: 'waiting', text: entry.text, goal: { maxTurns: 25, replaces: [entry.text] } },
  ]);
  expect(onClose).toHaveBeenCalledOnce();
});

it('does not silently replace what another tab wrote meanwhile', async () => {
  const press = await save();
  const other = { text: 'Written elsewhere', goal: { maxTurns: 10, replaces: [entry.text] } };
  await act(async () => void updateOutboxEntry(SCOPE, ID, 'c1', other));
  await press();
  expect(listOutbox(SCOPE, ID)).toMatchObject([other]);
  expect(onConflict).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();

  await press();
  expect(listOutbox(SCOPE, ID)).toMatchObject([
    { text: entry.text, goal: { maxTurns: 25, replaces: [entry.text, other.text] } },
  ]);
  expect(onClose).toHaveBeenCalledOnce();
});

it('saves once while it waits for another tab, and not after it was closed', async () => {
  let release!: () => void;
  const request = vi.fn((_name: string, run: () => Promise<unknown>) =>
    new Promise<void>((resolve) => (release = resolve)).then(run),
  );
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  const press = await save();
  request.mockClear();
  await press();
  await press();
  expect(document.querySelector('textarea')!.readOnly).toBe(true);
  expect(request).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  await act(async () => release());
  expect(listOutbox(SCOPE, ID)).toMatchObject([entry]);
  Reflect.deleteProperty(navigator, 'locks');
});

it.each([
  ['sent', () => removeOutboxEntries(SCOPE, ID, new Set(['c1']))],
  ['withdrawn', () => updateOutboxEntry(SCOPE, ID, 'c1', { state: 'withdrawn' })],
])('says so when the goal was %s while it was being edited', async (_label, change) => {
  const press = await save();
  await act(async () => void change());
  await press();
  expect(onGone).toHaveBeenCalledWith(entry.text);
  expect(onClose).not.toHaveBeenCalled();
});
