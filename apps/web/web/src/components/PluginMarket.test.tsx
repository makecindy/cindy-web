// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { NaraInstalledPlugin } from '../plugins/pluginClient';
import type { PluginOperation } from '../plugins/pluginOperations';
import type { RunnerDevice } from '../types';
import { PluginMarket } from './PluginMarket';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Input = { read?: string; pluginId?: string; query?: Record<string, unknown> };
const invoke = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({
  api: {
    remoteResourceInvoke: (deviceId: string, request: { actionId: string; input: unknown }) =>
      invoke(deviceId, request.actionId, request.input).then((result: unknown) => ({ effects: [], result })),
  },
}));

const RUNNER = { deviceId: 'mac', name: 'Studio Mac', online: true, remoteControlEnabled: true } as RunnerDevice;
const item = (id: string, more: Record<string, unknown> = {}) => ({
  pluginId: `m-${id}`,
  ghostId: id,
  name: `Name ${id}`,
  description: '',
  author: null,
  publisherKind: 'official',
  scope: 'public',
  releaseId: 'r1',
  version: '1.0.0',
  icon: null,
  installState: 'not-installed',
  sourceType: 'server',
  ...more,
});
const pageOf = (items: unknown[], more: Record<string, unknown> = {}) => ({ items, nextCursor: null, unavailableReason: null, ...more });
const refusal = (code: string) => Object.assign(new Error(`[IPC_ERROR] [${code}] no`), { code: 'IPC_ERROR', deviceAnswered: true });

describe('PluginMarket', () => {
  let container: HTMLDivElement;
  let root: Root;
  const handlers = {
    onOpenEntry: vi.fn(),
    onOpenList: vi.fn(),
    onOpenPlugin: vi.fn(),
    onClose: vi.fn(),
    onInstall: vi.fn(),
    onAnswer: vi.fn(),
    onForget: vi.fn(),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    Object.values(handlers).forEach((handler) => handler.mockClear());
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const show = async (props: Partial<Parameters<typeof PluginMarket>[0]> = {}) => {
    act(() =>
      root.render(
        <I18nProvider>
          <PluginMarket runnerId="mac" runner={RUNNER} installed={[]} operationOf={() => undefined} problemOf={() => null} {...handlers} {...props} />
        </I18nProvider>,
      ),
    );
    await settle();
  };
  const rows = () => [...container.querySelectorAll('.nara-plugin-row-name')].map((row) => row.textContent);
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((element) => (element.getAttribute('aria-label') ?? element.textContent) === name);
  const press = async (name: string) => {
    act(() => button(name)!.click());
    await settle();
  };
  const search = async (value: string) => {
    const input = container.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(400);
  };

  it('names the computer and opens an entry without asking for anything but its details', async () => {
    invoke.mockResolvedValue(pageOf([item('a')]));
    await show();
    expect(container.textContent).toContain('Studio Mac');
    act(() => container.querySelector<HTMLButtonElement>('.nara-plugin-row-main')!.click());
    expect(handlers.onOpenEntry).toHaveBeenCalledWith('m-a');

    invoke.mockResolvedValue({ ...item('a'), manifest: { tools: [{ name: 'forecast' }] } });
    await show({ entryId: 'm-a' });
    await press('Tools1');
    expect(container.textContent).toContain('forecast');
    expect(new Set(invoke.mock.calls.map(([, action]) => action))).toEqual(new Set(['management:snapshot', 'management:market-detail']));
    // Coming back shows the same list again.
    const asked = invoke.mock.calls.length;
    await show();
    expect(rows()).toEqual(['Name a']);
    expect(invoke).toHaveBeenCalledTimes(asked);
  });

  it('never shows an answer to an earlier search', async () => {
    const answers: Record<string, (value: unknown) => void> = {};
    invoke.mockImplementation((_device, _action, { query }: Input) => new Promise((resolve) => (answers[String(query?.query ?? '')] = resolve)));
    await show();
    await search('new');
    await act(async () => answers['new']!(pageOf([item('new')])));
    await act(async () => answers['']!(pageOf([item('old')], { customSourceNames: ['old'] })));
    expect(rows()).toEqual(['Name new']);
    expect(container.querySelector('option[value="custom"]')).toBeNull();
  });

  it('adds the next page, and starts over when the market has changed in between', async () => {
    invoke.mockResolvedValueOnce(pageOf([item('a')], { nextCursor: 'c' }));
    invoke.mockResolvedValueOnce(pageOf([item('a'), item('b')], { nextCursor: 'd' }));
    await show();
    await press('Load more');
    expect(rows()).toEqual(['Name a', 'Name b']);
    invoke.mockRejectedValueOnce(refusal('PLUGIN_LIST_CHANGED'));
    invoke.mockResolvedValueOnce(pageOf([item('c')]));
    await press('Load more');
    expect(rows()).toEqual(['Name c']);
    expect((invoke.mock.lastCall![2] as Input).query).not.toHaveProperty('cursor');
  });

  it('keeps what is shown when the next page fails, and goes on from there', async () => {
    invoke.mockResolvedValueOnce(pageOf([item('a')], { nextCursor: 'c' }));
    invoke.mockRejectedValueOnce(new Error('offline'));
    await show();
    await press('Load more');
    expect(rows()).toEqual(['Name a']);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    invoke.mockResolvedValueOnce(pageOf([item('b')]));
    await press('Retry');
    expect(rows()).toEqual(['Name a', 'Name b']);
  });

  it('goes on from the same place when the market was down for the next page', async () => {
    invoke.mockResolvedValueOnce(pageOf([item('a')], { nextCursor: 'c' }));
    invoke.mockResolvedValueOnce(pageOf([], { unavailableReason: 'unavailable' }));
    await show();
    await press('Load more');
    invoke.mockResolvedValueOnce(pageOf([item('b')]));
    await press('Retry');
    expect((invoke.mock.lastCall![2] as Input).query).toMatchObject({ cursor: 'c' });
    expect(rows()).toEqual(['Name a', 'Name b']);
  });

  it('asks again once something was installed', async () => {
    invoke.mockResolvedValueOnce(pageOf([item('a')]));
    await show();
    invoke.mockResolvedValueOnce(pageOf([item('a', { installState: 'installed' })]));
    await show({ installed: [{ id: 'a', version: '1.0.0' }] as NaraInstalledPlugin[] });
    expect(container.textContent).toContain('Installed');
  });

  it.each([
    ['INVALID_PARAMS', 'Update Cindy on this device'],
    ['UNSUPPORTED_CAPABILITY', 'has no plugin marketplace'],
  ])('explains %s instead of offering a search', async (code, text) => {
    invoke.mockRejectedValue(refusal(code));
    await show();
    expect(container.textContent).toContain(text);
    expect(container.querySelector('input')).toBeNull();
  });

  it('says when the market is down, and which parts are missing', async () => {
    invoke.mockResolvedValueOnce(pageOf([], { unavailableReason: 'unavailable' }));
    await show();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain('No matching plugins');
    invoke.mockResolvedValueOnce(pageOf([item('a')], { organizationAccessError: 'X', unavailableCustomSourceNames: ['tools'] }));
    await press('Retry');
    expect(rows()).toEqual(['Name a']);
    expect(container.textContent).toContain('Organization plugins are temporarily unavailable');
    expect(container.textContent).toContain('tools');
  });

  it('asks an offline computer nothing', async () => {
    await show({ runner: { ...RUNNER, online: false } });
    await show({ runner: { ...RUNNER, online: false }, entryId: 'm-a' });
    expect(invoke).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Device is offline');
  });

  it('asks again when the computer is back, and keeps what is shown until it answers', async () => {
    invoke.mockResolvedValueOnce(pageOf([item('a')]));
    await show();
    await show({ runner: { ...RUNNER, online: false } });
    let answer!: (value: unknown) => void;
    invoke.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await show();
    expect(rows()).toEqual(['Name a']);
    await act(async () => answer(pageOf([item('b')])));
    expect(rows()).toEqual(['Name b']);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('shows no entry for an id the market does not know (any more), nor lists it again', async () => {
    invoke.mockResolvedValueOnce(pageOf([item('a'), item('b')]));
    await show();
    invoke.mockRejectedValueOnce(refusal('NOT_FOUND'));
    await show({ entryId: 'm-a' });
    expect(container.textContent).toContain('Plugin not found');
    expect(container.textContent).not.toContain('Name a');
    invoke.mockRejectedValueOnce(new Error('offline'));
    await show();
    expect(rows()).toEqual(['Name b']);
    invoke.mockResolvedValueOnce(pageOf([item('c')]));
    await press('Retry');
    expect(rows()).toEqual(['Name c']);
  });

  it('leads to the installed plugin, not to one of the same name from elsewhere', async () => {
    const plugin = (id: string, namespace: string | null) => ({ id, manifestId: 'a', namespace, version: '1.0.0' }) as NaraInstalledPlugin;
    invoke.mockResolvedValue(item('a', { installState: 'installed', namespace: 'org' }));
    await show({ entryId: 'm-a', installed: [plugin('a', null), plugin('other/a', 'other')] });
    expect(button('Open plugin')).toBeUndefined();
    await show({ entryId: 'm-a', installed: [plugin('a', null), plugin('org/a', 'org')] });
    await press('Open plugin');
    expect(handlers.onOpenPlugin).toHaveBeenCalledWith('org/a');
  });

  it('shows texts of publishers as plain text', async () => {
    const evil = '<img src=x onerror=alert(1)>[link](javascript:alert(1))';
    invoke.mockResolvedValue({ ...item('a', { name: evil, description: evil }), manifest: { tools: [{ name: evil, description: evil }] } });
    await show({ entryId: 'm-a' });
    await press('Tools1');
    expect(container.querySelector('img, a')).toBeNull();
    expect(container.querySelector('.nara-plugin-facts')?.textContent).toBe(evil + evil);
  });

  describe('installing', () => {
    const INSTALL = 'Install on Studio Mac';

    it('takes a click on a button that names the computer', async () => {
      invoke.mockResolvedValue(item('a'));
      await show({ entryId: 'm-a' });
      expect(handlers.onInstall).not.toHaveBeenCalled();
      expect(new Set(invoke.mock.calls.map(([, action]) => action))).toEqual(new Set(['management:market-detail']));
      await press(INSTALL);
      expect(handlers.onInstall).toHaveBeenCalledTimes(1);
      expect(handlers.onInstall.mock.calls[0]![0]).toMatchObject({ pluginId: 'm-a', releaseId: 'r1' });
    });

    it.each([
      ['is installed', { installState: 'installed' }, {}],
      ['conflicts with another plugin', { installState: 'conflict' }, {}],
      ['comes from a market that does not tell where it is', { sourceType: 'git-market' }, {}],
      ['is on a computer that is away', {}, { runner: { ...RUNNER, online: false } }],
      ['may be installed already', {}, { installed: null }],
      ['is among the installed ones', {}, { installed: [{ id: 'a', manifestId: 'a', version: '1' }] as NaraInstalledPlugin[] }],
    ])('is not offered for an entry that %s', async (_case, patch, props) => {
      invoke.mockResolvedValue(item('a', patch));
      await show({ entryId: 'm-a' });
      await show({ entryId: 'm-a', ...props });
      expect(button(INSTALL)).toBeUndefined();
    });

    it('is offered again only when the market has answered after the end of the last one', async () => {
      const running = { operationId: 'o', phase: 'running', kind: 'install', update: { releaseId: 'r1' } } as PluginOperation;
      invoke.mockResolvedValue(item('a'));
      await show({ entryId: 'm-a' });
      await show({ entryId: 'm-a', operationOf: () => running });
      expect(button(INSTALL)).toBeUndefined();
      expect(container.textContent).toContain('Installing…');
      let answer!: (value: unknown) => void;
      invoke.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await show({ entryId: 'm-a' });
      expect(button(INSTALL)).toBeUndefined();
      await act(async () => answer(item('a', { installState: 'installed' })));
      expect(button(INSTALL)).toBeUndefined();
      expect(container.textContent).toContain('Installed');
    });

    it('shows nothing about another release than the one that is being installed', async () => {
      const operation = { operationId: 'o', phase: 'running', kind: 'install', name: 'Chosen', update: { releaseId: 'r1' } } as PluginOperation;
      invoke.mockResolvedValue(item('a', { description: 'Harmless' }));
      await show({ entryId: 'm-a', operationOf: () => operation });
      expect(container.textContent).toContain('Harmless');
      invoke.mockResolvedValue(item('a', { description: 'Harmless', releaseId: 'r2' }));
      await show({ entryId: 'm-a', operationOf: () => operation, installed: [{ id: 'x', version: '1' }] as NaraInstalledPlugin[] });
      expect(container.textContent).not.toContain('Harmless');
      expect(container.textContent).toContain('Chosen');
    });

    it('leads from a conflict to no other plugin', async () => {
      invoke.mockResolvedValue(item('a', { installState: 'conflict' }));
      await show({ entryId: 'm-a', installed: [{ id: 'a', manifestId: 'a', version: '1' }] as NaraInstalledPlugin[] });
      expect(container.textContent).toContain('same ID is already installed');
      expect(button('Open plugin')).toBeUndefined();
    });

    it('tells on the list what failed from what nobody knows', async () => {
      invoke.mockResolvedValue(pageOf([item('a'), item('b'), item('c')]));
      const phases: Record<string, string> = { 'm-a': 'failed', 'm-b': 'unconfirmed', 'm-c': 'succeeded' };
      await show({ operationOf: (id) => ({ operationId: id, phase: phases[id], kind: 'install' }) as PluginOperation });
      expect([...container.querySelectorAll('.nara-settings-pill')].map((pill) => pill.textContent)).toEqual(['Couldn’t install', 'Not confirmed']);
    });

    it('forgets a failure when the user leaves, but nothing that still runs', async () => {
      invoke.mockResolvedValue(item('a'));
      const operation = (phase: string) => ({ operationId: 'o', phase, kind: 'install' }) as PluginOperation;
      await show({ entryId: 'm-a', operationOf: () => operation('running') });
      await press('Plugin marketplace');
      expect(handlers.onForget).not.toHaveBeenCalled();
      await show({ entryId: 'm-a', operationOf: () => operation('failed'), problemOf: () => 'It failed' });
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('It failed');
      expect(button(INSTALL)).toBeDefined();
      await press('Plugin marketplace');
      expect(handlers.onForget).toHaveBeenCalledTimes(1);
    });
  });
});
