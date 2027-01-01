// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const catalogReads = vi.hoisted(() => [] as Array<{ executorId: string; enabled: boolean }>);
const catalogState = vi.hoisted(() => ({ catalog: { allItems: [] } as unknown }));

vi.mock('../useRunnerModelCatalog', () => ({
  useRunnerModelCatalog: (args: { executorId: string; enabled: boolean }) => {
    catalogReads.push({ executorId: args.executorId, enabled: args.enabled });
    return { catalog: catalogState.catalog, runnerMeta: null, loading: false };
  },
}));

import type { OrcaWorkerRoleEntry } from '@cindy/device-link';
import { DEFAULT_ORCA_COLLABORATION_SETTINGS, type OrcaTeamWorker } from '@cindy/maker-shared/orca-team';
import { api } from '../api';
import { I18nProvider } from '../i18n';
import { buildModelPickerCatalog } from '../modelPicker';
import type { OrcaWorkerProjectSupport, RunnerDevice, UnifiedThread } from '../types';
import { OrcaWorkerModal } from './OrcaWorkerModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function runner(deviceId: string, name: string, online: boolean): RunnerDevice {
  return {
    deviceId,
    name,
    online,
    remoteControlEnabled: true,
    busy: false,
    platform: 'darwin',
    appVersion: '1.0.0',
    lastSeenAt: 0,
    transport: 'device-link',
    path: null,
    rttMs: null,
    linked: true,
    isSelf: false,
  };
}

const RUNNERS = [runner('dev-1', 'Studio', true), runner('dev-2', 'Linux box', true), runner('dev-3', 'Laptop', false)];
const LEAD = {
  id: 'dev-1::lead',
  sessionId: 'lead',
  executorId: 'dev-1',
  executorName: 'Studio',
  agentKind: 'claude-code',
  remoteHostId: null,
  workingDir: '/work/app',
} as unknown as UnifiedThread;

let container: HTMLDivElement;
let root: Root;

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

function setup(
  support: OrcaWorkerProjectSupport | Promise<OrcaWorkerProjectSupport>,
  inherited = { directory: '/work/app', baseRepo: '/work/app', exists: true },
  runners: RunnerDevice[] = RUNNERS,
  lead: UnifiedThread = LEAD,
  kind: 'create' | 'start' = 'create',
) {
  vi.spyOn(api, 'listOrcaExecutionDevices').mockResolvedValue([
    { deviceId: 'dev-2', name: 'Linux box', platform: 'linux', supported: true, supportsAgentDevice: true },
    { deviceId: 'dev-3', name: 'Laptop', platform: 'darwin', supported: true },
  ]);
  vi.spyOn(api, 'readOrcaWorkerProjectSupport').mockReturnValue(Promise.resolve(support));
  const context = vi.spyOn(api, 'getOrcaWorkerProjectContext').mockResolvedValue({
    recordedDirectory: inherited.directory,
    inherited,
    dialogue: false,
    projects: [{ path: '/work/docs', name: 'docs', missing: false }],
  });
  const probe = vi.spyOn(api, 'probeOrcaWorkerProject').mockImplementation(async (_lead, directory) => ({
    directory,
    baseRepo: directory === '/work/docs/site' ? '/work/docs' : directory,
    exists: true,
  }));
  const list = vi.spyOn(api, 'listRunnerDirectory').mockImplementation(async (_deviceId, path) => {
    const resolved = path === '~' ? '/home' : path;
    return {
      path: resolved,
      parent: resolved === '/home' ? '/' : '/home',
      entries: resolved === '/home' ? [{ name: 'repo', path: '/home/repo' }] : [],
    };
  });
  const onCreateWorker = vi.fn(async () => undefined);
  const onStartCollab = vi.fn(async () => undefined);
  const renderRunners = (currentRunners: RunnerDevice[]) => act(() => {
    root.render(
      <I18nProvider>
        <OrcaWorkerModal
          mode={{ kind, leadThreadId: 'dev-1::lead' }}
          leadThread={lead}
          existingWorkers={[]}
          runners={currentRunners}
          onClose={vi.fn()}
          onStartCollab={onStartCollab}
          onCreateWorker={onCreateWorker}
          onUpdateWorker={vi.fn(async () => undefined)}
        />
      </I18nProvider>,
    );
  });
  renderRunners(runners);
  return { onCreateWorker, onStartCollab, context, probe, list, renderRunners };
}

const q = <T extends Element>(selector: string) => container.querySelector<T>(selector);
const click = async (el: Element | null) => {
  act(() => {
    (el as HTMLElement).click();
  });
  await flush();
};
const submit = () => click(q('.nara-orca-modal-footer button[type="submit"]'));
const dirChip = () => q<HTMLButtonElement>('.nara-orca-dir-chip');
const dirRow = (label: string) =>
  [...container.querySelectorAll('.nara-orca-dir-list [role="option"]')].find((row) =>
    row.querySelector('.nara-popover-row-title')?.textContent === label,
  ) ?? null;
const selectDevice = async (deviceId: string) => {
  const select = [...container.querySelectorAll<HTMLSelectElement>('select')].find((el) =>
    [...el.options].some((option) => option.value === deviceId),
  )!;
  act(() => {
    select.value = deviceId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
};
const sentOptions = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.at(-1)?.[1] as Record<string, unknown>;

beforeEach(() => {
  vi.spyOn(api, 'getOrcaCollaborationSettings').mockResolvedValue(DEFAULT_ORCA_COLLABORATION_SETTINGS);
  vi.spyOn(api, 'getOrcaWorkerPermission').mockResolvedValue(null);
  vi.spyOn(api, 'getOrcaWorkerRoles').mockRejectedValue(new Error('[CHANNEL_NOT_ALLOWED] maker:worker-roles:get'));
  vi.spyOn(api, 'applyOrcaWorkerRoles').mockResolvedValue(undefined);
  vi.spyOn(api, 'getModelGroups').mockResolvedValue([]);
  catalogReads.length = 0;
  catalogState.catalog = { allItems: [] };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('OrcaWorkerModal execution device reachability', () => {
  it('uses the Lead remote worker preset including its provider and effort only on another computer', async () => {
    vi.mocked(api.getOrcaCollaborationSettings).mockResolvedValue({
      ...DEFAULT_ORCA_COLLABORATION_SETTINGS,
      remoteWorkerModel: { agent: 'acp', model: 'team-model', providerId: 'acp-plugin:test:engine', effort: 'high' },
    });
    const { onCreateWorker } = setup({ project: false, dialogue: false });
    await flush();
    await selectDevice('dev-2');
    expect(q<HTMLSelectElement>('.nara-orca-task-toolbar .nara-orca-select')?.selectedOptions[0]?.textContent).toContain('team-model · High');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ agent: 'acp', model: 'team-model', providerId: 'acp-plugin:test:engine', effort: 'high', executionDeviceId: 'dev-2' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('agentDeviceId');
    await selectDevice('dev-1');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ agent: 'claude-code' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('model');
  });

  it('rediscovers the selected runner when it reconnects after the Lead', async () => {
    const { renderRunners, onCreateWorker } = setup({ project: false, dialogue: false });
    await flush();
    await selectDevice('dev-2');
    renderRunners([]);
    await flush();
    vi.mocked(api.listOrcaExecutionDevices).mockResolvedValueOnce([]);
    renderRunners([RUNNERS[0]!]);
    await flush();
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    renderRunners(RUNNERS);
    await flush();
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ executionDeviceId: 'dev-2' });
  });

  it('shows unreachable devices as disabled, never reads their models and blocks submit', async () => {
    const { onCreateWorker, list } = setup({ project: false, dialogue: false });
    await flush();
    const options = [...container.querySelectorAll<HTMLOptionElement>('option')];
    const laptop = options.find((option) => option.value === 'dev-3')!;
    const linux = options.find((option) => option.value === 'dev-2')!;
    expect(laptop.disabled).toBe(true);
    expect(laptop.textContent).toBe('Laptop · Unreachable');
    expect(linux.disabled).toBe(false);

    await selectDevice('dev-3');
    expect(catalogReads.filter((read) => read.executorId === 'dev-3' && read.enabled)).toEqual([]);
    expect(dirChip()).toBeNull();
    expect(q<HTMLButtonElement>('.nara-orca-modal-footer button[type="submit"]')!.disabled).toBe(true);
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('treats the Lead computer going offline like an unreachable device', async () => {
    const offlineLead = [runner('dev-1', 'Studio', false), ...RUNNERS.slice(1)];
    const { onCreateWorker, context, list } = setup(
      { project: true, dialogue: true },
      undefined,
      offlineLead,
    );
    await flush();
    expect(catalogReads.filter((read) => read.enabled)).toEqual([]);
    expect(api.readOrcaWorkerProjectSupport).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
    expect(dirChip()).toBeNull();
    expect(q('.nara-orca-unreachable')?.textContent).toBe('Studio · Unreachable');
    expect(q<HTMLButtonElement>('.nara-orca-modal-footer button[type="submit"]')!.disabled).toBe(true);
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('closes an open directory step when the Lead computer drops offline', async () => {
    const { list } = setup({ project: true, dialogue: true });
    await flush();
    await click(dirChip());
    expect(q('.nara-orca-dir-list')).not.toBeNull();
    act(() => {
      root.render(
        <I18nProvider>
          <OrcaWorkerModal
            mode={{ kind: 'create', leadThreadId: 'dev-1::lead' }}
            leadThread={LEAD}
            existingWorkers={[]}
            runners={[runner('dev-1', 'Studio', false), ...RUNNERS.slice(1)]}
            onClose={vi.fn()}
            onStartCollab={vi.fn(async () => undefined)}
            onCreateWorker={vi.fn(async () => undefined)}
            onUpdateWorker={vi.fn(async () => undefined)}
          />
        </I18nProvider>,
      );
    });
    await flush();
    expect(q('.nara-orca-dir-list')).toBeNull();
    expect(dirChip()).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(q<HTMLButtonElement>('.nara-orca-modal-footer button[type="submit"]')!.disabled).toBe(true);
  });
});

describe('OrcaWorkerModal Worker directory', () => {
  it('keeps keyboard focus in place as the directory steps open and close', async () => {
    setup({ project: true, dialogue: true });
    await flush();
    const escape = async () => {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      await flush();
    };
    await click(dirChip());
    expect(document.activeElement).toBe(dirRow("Lead's project"));
    await click(dirRow('Another folder…'));
    expect(document.activeElement?.getAttribute('role')).toBe('combobox');
    await escape();
    expect(document.activeElement).toBe(dirRow('Another folder…'));
    await escape();
    expect(document.activeElement).toBe(dirChip());
    await click(dirChip());
    await click(dirRow('Chat'));
    expect(document.activeElement).toBe(dirChip());
    await click(dirChip());
    expect(document.activeElement).toBe(dirRow('Chat'));
  });

  it('keeps the old request and offers no directory step when the host lacks the capability', async () => {
    const { onCreateWorker, context } = setup({ project: false, dialogue: false });
    await flush();
    expect(dirChip()).toBeNull();
    expect(context).not.toHaveBeenCalled();
    await submit();
    expect(sentOptions(onCreateWorker)).toEqual({
      role: 'reviewer',
      label: expect.any(String),
      agent: 'claude-code',
    });
  });

  it('waits for the Lead directory lookup before allowing a Worker on the Lead computer', async () => {
    const { onCreateWorker } = setup(new Promise<OrcaWorkerProjectSupport>(() => undefined));
    await flush();
    expect(q<HTMLButtonElement>('.nara-orca-modal-footer button[type="submit"]')!.disabled).toBe(true);
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    await selectDevice('dev-2');
    expect(q<HTMLButtonElement>('.nara-orca-modal-footer button[type="submit"]')!.disabled).toBe(false);
  });

  it('inherits the Lead project by default and sends a dialogue Worker when chosen', async () => {
    const { onCreateWorker } = setup({ project: true, dialogue: true });
    await flush();
    expect(dirChip()?.textContent).toBe("Lead's project");
    await submit();
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workingDir');
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workerDialogue');

    await click(dirChip());
    expect(q('.nara-orca-task-box')).toBeNull();
    await click(dirRow('Chat'));
    expect(dirChip()?.textContent).toBe('Chat');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerDialogue: true });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workingDir');
  });

  it('blocks inheriting a Lead project that no longer exists until another directory is chosen', async () => {
    const { onCreateWorker } = setup(
      { project: true, dialogue: true },
      { directory: '/work/gone', baseRepo: null, exists: false },
    );
    await flush();
    const submitButton = () => q<HTMLButtonElement>('.nara-orca-modal-footer button[type="submit"]')!;
    expect(submitButton().disabled).toBe(true);
    await click(dirChip());
    expect(dirRow("Lead's project")?.textContent).toContain('Not found');
    await click(dirRow('Chat'));
    expect(submitButton().disabled).toBe(false);
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerDialogue: true });
  });

  it('hides the dialogue choice when only the project capability is declared', async () => {
    setup({ project: true, dialogue: false });
    await flush();
    await click(dirChip());
    expect(dirRow('Chat')).toBeNull();
    expect(dirRow("Lead's project")).not.toBeNull();
  });

  it('probes another project on the Lead computer and sends its project and directory', async () => {
    const { onCreateWorker, probe } = setup({ project: true, dialogue: true });
    await flush();
    await click(dirChip());
    await click(dirRow('docs'));
    await submit();
    expect(probe).toHaveBeenCalledWith('dev-1::lead', '/work/docs');
    expect(sentOptions(onCreateWorker)).toMatchObject({ projectPath: '/work/docs', workingDir: '/work/docs' });
  });

  it('picks a specified path on the Lead computer with the folder path field', async () => {
    const { onCreateWorker, list } = setup({ project: true, dialogue: true });
    await flush();
    await click(dirChip());
    await click(dirRow('Another folder…'));
    await vi.waitFor(() => expect(list).toHaveBeenCalledWith('dev-1', '~'));
    await flush();
    expect(container.querySelectorAll('.nara-orca-modal-body input')).toHaveLength(1);
    await click(q('.nara-orca-modal-footer .nara-btn-primary'));
    expect(dirChip()?.textContent).toBe('home');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ projectPath: '/home', workingDir: '/home' });
  });

  it('offers dialogue or a specified path on another computer without the Lead capability', async () => {
    const { onCreateWorker, list } = setup({ project: false, dialogue: false });
    await flush();
    await selectDevice('dev-2');
    expect(dirChip()?.textContent).toBe('Chat');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ executionDeviceId: 'dev-2' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workingDir');

    await click(dirChip());
    expect(dirRow("Lead's project")).toBeNull();
    await click(dirRow('Another folder…'));
    await vi.waitFor(() => expect(list).toHaveBeenCalledWith('dev-2', '~'));
    await flush();
    await click(q('.nara-orca-modal-footer .nara-btn-primary'));
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ executionDeviceId: 'dev-2', workingDir: '/home' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('projectPath');
  });

  it('shows localized copy instead of the raw refusal and keeps the requested directory', async () => {
    const { onCreateWorker } = setup({ project: true, dialogue: true });
    onCreateWorker.mockRejectedValueOnce(
      new Error('[ORCA_WORKER_PROJECT_UNSUPPORTED] controlled device could not confirm Worker project support'),
    );
    await flush();
    await click(dirChip());
    await click(dirRow('Chat'));
    await submit();
    expect(q('[role="alert"]')?.textContent).toBe(
      "Couldn't confirm Worker directory support. No Worker was created.",
    );
    expect(dirChip()?.textContent).toBe('Chat');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerDialogue: true });
  });

  it('tells a refusal from an outcome that is not known', async () => {
    const { onCreateWorker } = setup({ project: true, dialogue: true });
    await flush();
    onCreateWorker.mockRejectedValueOnce(new Error('[IPC_ERROR] [WORKER_LIMIT_HARD_EXCEEDED] worker limit reached'));
    await submit();
    expect(q('[role="alert"]')?.textContent).toBe('The Worker hard limit is reached. Archive a Worker first.');
    onCreateWorker.mockRejectedValueOnce(
      Object.assign(new Error('[ORCA_CREATE_UNCONFIRMED] no answer'), { code: 'ORCA_CREATE_UNCONFIRMED' }),
    );
    await submit();
    expect(q('[role="alert"]')?.textContent).toBe(
      "Couldn't confirm that the Worker was created. Check the team before trying again.",
    );
  });
});

describe('OrcaWorkerModal model choices', () => {
  it('lists one choice for two connections to the same login on the Lead computer', async () => {
    const claude = (id: string, name: string) => ({
      id,
      name,
      connected: true,
      subscriptionAccountKeys: ['anthropic:acct-1'],
      agents: ['claude-code'],
      routing: { 'claude-code': { wireProtocol: 'anthropic-messages' } },
      models: {
        'claude-code': [{ id: 'claude-opus-5-5', name: 'Opus 5.5', efforts: [], contextWindow: 200_000 }],
      },
    });
    catalogState.catalog = buildModelPickerCatalog({
      deviceId: 'dev-1',
      workdirs: [],
      agents: [{ id: 'claude-code', name: 'Claude Code' }],
      providers: [claude('anthropic', 'Claude'), claude('anthropic-2', 'Claude 2')],
    });
    setup({ project: false, dialogue: false });
    await flush();
    const labels = [...container.querySelectorAll<HTMLOptionElement>('option')].map(
      (option) => option.textContent ?? '',
    );
    expect(labels.filter((label) => label.includes('Opus 5.5'))).toEqual(['Opus 5.5 · Claude']);
  });

  it('remembers the manual model on its runner and blocks submission if that model disappears', async () => {
    catalogState.catalog = buildModelPickerCatalog({
      deviceId: 'dev-2',
      workdirs: [],
      agents: [{ id: 'codex', name: 'Codex' }],
      providers: [{
        id: 'openai', name: 'OpenAI', connected: true, agents: ['codex'],
        routing: { codex: { wireProtocol: 'openai-responses' } },
        models: { codex: [{ id: 'test-model', name: 'Test model', efforts: [] }] },
      }],
    });
    const { renderRunners, onCreateWorker } = setup({ project: false, dialogue: false });
    await flush();
    await selectDevice('dev-2');
    const picker = q<HTMLSelectElement>('.nara-orca-task-toolbar .nara-orca-select')!;
    const key = picker.options[1]!.value;
    act(() => {
      picker.value = key;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await selectDevice('dev-1');
    expect(picker.value).toBe('');
    await selectDevice('dev-2');
    expect(picker.value).toBe(key);
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ model: 'test-model', executionDeviceId: 'dev-2', agent: 'codex' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('agentDeviceId');
    catalogState.catalog = { allItems: [] };
    renderRunners(RUNNERS);
    await flush();
    expect(picker.selectedOptions[0]?.disabled).toBe(true);
    expect(q<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    await submit();
    expect(onCreateWorker).toHaveBeenCalledTimes(1);
  });

  it('lists one choice when the duplicate connection holds a favorite for the same model', async () => {
    const claude = (id: string, name: string) => ({
      id,
      name,
      connected: true,
      subscriptionAccountKeys: ['anthropic:acct-1'],
      agents: ['claude-code'],
      routing: { 'claude-code': { wireProtocol: 'anthropic-messages' } },
      models: {
        'claude-code': [{ id: 'claude-opus-5-5', name: 'Opus 5.5', efforts: [], contextWindow: 200_000 }],
      },
    });
    catalogState.catalog = buildModelPickerCatalog({
      deviceId: 'dev-1',
      workdirs: [],
      agents: [{ id: 'claude-code', name: 'Claude Code' }],
      providers: [claude('anthropic', 'Claude'), claude('anthropic-2', 'Claude 2')],
      favorites: [{ uid: 'fav-2', providerId: 'anthropic-2', modelId: 'claude-opus-5-5', agent: 'cc' }],
    });
    setup({ project: false, dialogue: false });
    await flush();
    const labels = [...container.querySelectorAll<HTMLOptionElement>('option')].map(
      (option) => option.textContent ?? '',
    );
    expect(labels.filter((label) => label.includes('Opus 5.5'))).toEqual(['Opus 5.5 · Claude']);
  });
});

describe('OrcaWorkerModal roles', () => {
  const type = async (input: HTMLInputElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
  };
  const edit = async (role: string, label: string) => {
    const onUpdateWorker = vi.fn(async () => undefined);
    const worker = { workerId: 'w1', sessionId: 's1', role, label } as OrcaTeamWorker;
    act(() => {
      root.render(
        <I18nProvider>
          <OrcaWorkerModal
            mode={{ kind: 'edit', leadThreadId: 'dev-1::lead', worker }}
            leadThread={LEAD}
            existingWorkers={[worker]}
            runners={RUNNERS}
            onClose={vi.fn()}
            onStartCollab={vi.fn(async () => undefined)}
            onCreateWorker={vi.fn(async () => undefined)}
            onUpdateWorker={onUpdateWorker}
          />
        </I18nProvider>,
      );
    });
    await flush();
    return { onUpdateWorker, inputs: [...container.querySelectorAll<HTMLInputElement>('input.nara-input')] };
  };

  it('creates the built-in role when its shown name is typed as a custom one', async () => {
    const { onCreateWorker } = setup({ project: false, dialogue: false });
    await flush();
    await click(q('.nara-orca-role-add-chip'));
    await type(q<HTMLInputElement>('.nara-orca-role-custom-input')!, ' develop ');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ role: 'developer', label: 'developer' });
    await type(q<HTMLInputElement>('.nara-orca-role-custom-input')!, 'Copywriter');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ role: 'Copywriter', label: 'copywriter' });
  });

  it('edits a role by its shown name and leaves an untouched one alone', async () => {
    const builtin = await edit('developer', 'developer');
    expect(builtin.inputs[0]!.value).toBe('Develop');
    await type(builtin.inputs[1]!, 'frontend');
    await submit();
    expect(builtin.onUpdateWorker).toHaveBeenLastCalledWith('dev-1::lead', 'w1', { label: 'frontend' });
    await type(builtin.inputs[0]!, 'review');
    await submit();
    expect(builtin.onUpdateWorker).toHaveBeenLastCalledWith('dev-1::lead', 'w1', {
      role: 'reviewer',
      label: 'frontend',
    });

    act(() => root.unmount());
    root = createRoot(container);
    const lookalike = await edit('Review', 'worker');
    await type(lookalike.inputs[1]!, 'copy');
    await submit();
    expect(lookalike.onUpdateWorker).toHaveBeenLastCalledWith('dev-1::lead', 'w1', { label: 'copy' });
  });
});

describe('OrcaWorkerModal permission', () => {
  const FULL_DEFAULT = {
    defaultMode: 'bypassPermissions',
    override: null,
    canSkipFullAccessConfirmation: true,
    followsLeadPermissionDefault: true,
  } as const;
  const control = () => q<HTMLSelectElement>('.nara-orca-perm-btn select')!;
  const shown = () => q('.nara-orca-perm-btn')!.querySelector('span')!.textContent;
  const choose = async (value: string) => {
    act(() => {
      control().value = value;
      control().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
  };
  const dialogButton = (label: string) =>
    [...document.querySelectorAll('.nara-confirm-dialog button')].find((button) => button.textContent === label) ?? null;
  const open = async (preference: Awaited<ReturnType<typeof api.getOrcaWorkerPermission>>, lead = LEAD) => {
    vi.mocked(api.getOrcaWorkerPermission).mockResolvedValue(preference);
    const view = setup({ project: false, dialogue: false }, undefined, RUNNERS, lead);
    await flush();
    return view;
  };

  it('names the default permission and tells the computer that the Worker follows it', async () => {
    const { onCreateWorker } = await open(FULL_DEFAULT);
    expect(shown()).toBe('Default (Full access)');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ followsWorkerPermissionDefault: true });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workerPermissionMode');
  });

  it('shows a permission that was set by hand and sends it', async () => {
    const { onCreateWorker } = await open({ ...FULL_DEFAULT, override: 'auto' });
    expect(shown()).toBe('Auto');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerPermissionMode: 'auto' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('followsWorkerPermissionDefault');
  });

  it('follows a Lead with full access whatever was set by hand', async () => {
    const { onCreateWorker } = await open(
      { ...FULL_DEFAULT, override: 'auto' },
      { ...LEAD, permissionMode: 'bypassPermissions' },
    );
    expect(shown()).toBe('Default (Full access)');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ followsWorkerPermissionDefault: true });
  });

  it('leaves the choice to a computer that cannot tell its default', async () => {
    const { onCreateWorker } = await open(null);
    expect(shown()).toBe('Default');
    await submit();
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workerPermissionMode');
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('followsWorkerPermissionDefault');
    await choose('auto');
    expect(control().options[0]!.textContent).toBe('Default');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerPermissionMode: 'auto' });
    await choose('default');
    expect(shown()).toBe('Default');
  });

  it('restores a default of full access only after it is confirmed', async () => {
    const reset = vi.spyOn(api, 'resetOrcaWorkerPermission').mockResolvedValue(FULL_DEFAULT);
    const { onCreateWorker } = await open({ ...FULL_DEFAULT, override: 'auto' });
    await choose('default');
    expect(reset).not.toHaveBeenCalled();
    await click(dialogButton('Keep current permissions'));
    expect(reset).not.toHaveBeenCalled();
    expect(shown()).toBe('Auto');

    vi.mocked(api.getOrcaWorkerPermission).mockResolvedValue(FULL_DEFAULT);
    await choose('default');
    await click(dialogButton('Enable Full access'));
    expect(reset).toHaveBeenCalledExactlyOnceWith('dev-1', true);
    expect(shown()).toBe('Default (Full access)');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ followsWorkerPermissionDefault: true });
  });

  it('confirms the full access that comes from the Lead, not from the computer', async () => {
    const autoDefault = { ...FULL_DEFAULT, defaultMode: 'auto' } as const;
    const reset = vi.spyOn(api, 'resetOrcaWorkerPermission');
    await open({ ...autoDefault, override: 'auto' }, { ...LEAD, permissionMode: 'bypassPermissions' });
    await choose('auto');
    expect(control().options[0]!.textContent).toBe('Restore default (Full access)');
    await choose('default');
    expect(shown()).toBe('Auto');
    await click(dialogButton('Enable Full access'));
    expect(shown()).toBe('Default (Full access)');
    expect(reset).not.toHaveBeenCalled();
  });

  it('starts a team without a field that its request does not have', async () => {
    vi.mocked(api.getOrcaWorkerPermission).mockResolvedValue(FULL_DEFAULT);
    const { onStartCollab } = setup({ project: false, dialogue: false }, undefined, RUNNERS, LEAD, 'start');
    await flush();
    await submit();
    expect(onStartCollab).toHaveBeenCalledOnce();
    expect(sentOptions(onStartCollab)).not.toHaveProperty('followsWorkerPermissionDefault');
    expect(sentOptions(onStartCollab)).not.toHaveProperty('workerPermissionMode');
  });

  it('does not ask again when full access was already set by hand', async () => {
    const reset = vi.spyOn(api, 'resetOrcaWorkerPermission').mockResolvedValue(FULL_DEFAULT);
    await open({ ...FULL_DEFAULT, override: 'bypassPermissions' });
    await choose('default');
    expect(document.querySelector('.nara-confirm-dialog')).toBeNull();
    expect(reset).toHaveBeenCalledExactlyOnceWith('dev-1', false);
  });

  it('keeps the permission and says why when the computer refuses to restore it', async () => {
    const reset = vi.spyOn(api, 'resetOrcaWorkerPermission').mockRejectedValue(
      new Error('[IPC_ERROR] [PRECONDITION_FAILED] worker-prefs-window-unavailable'),
    );
    const { onCreateWorker } = await open({ ...FULL_DEFAULT, override: 'auto' });
    await choose('default');
    await click(dialogButton('Enable Full access'));
    expect(q('[role="alert"]')?.textContent).toContain('Open the Cindy main window');
    expect(shown()).toBe('Auto');
    reset.mockResolvedValue({ ...FULL_DEFAULT, override: 'auto' });
    await choose('default');
    await click(dialogButton('Enable Full access'));
    expect(q('[role="alert"]')?.textContent).toContain('Reopen the Worker form');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerPermissionMode: 'auto' });
  });

  it('stays open and creates no Worker while the permission is being restored', async () => {
    vi.spyOn(api, 'resetOrcaWorkerPermission').mockReturnValue(new Promise(() => undefined));
    const { onCreateWorker } = await open({ ...FULL_DEFAULT, override: 'bypassPermissions' });
    await choose('default');
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    expect(q<HTMLButtonElement>('[data-modal-close]')!.disabled).toBe(true);
  });

  it('waits for the default unless a permission is picked', async () => {
    vi.mocked(api.getOrcaWorkerPermission).mockReturnValue(new Promise(() => undefined));
    const { onCreateWorker } = setup({ project: false, dialogue: false });
    await flush();
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    await choose('auto');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerPermissionMode: 'auto' });
  });

  it('keeps the permission it knows when the computer goes silent after a refused restore', async () => {
    vi.spyOn(api, 'resetOrcaWorkerPermission').mockRejectedValue(new Error('No'));
    const { onCreateWorker } = await open({ ...FULL_DEFAULT, defaultMode: 'auto', override: 'bypassPermissions' });
    vi.mocked(api.getOrcaWorkerPermission).mockResolvedValue(null);
    await choose('default');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerPermissionMode: 'bypassPermissions' });
  });

  it('asks again after the computer was away and sends nothing it said before', async () => {
    const { onCreateWorker, renderRunners } = await open({ ...FULL_DEFAULT, override: 'bypassPermissions' });
    renderRunners([{ ...RUNNERS[0]!, online: false }, ...RUNNERS.slice(1)]);
    await flush();
    let answer!: (value: null) => void;
    vi.mocked(api.getOrcaWorkerPermission).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderRunners(RUNNERS);
    await flush();
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    act(() => answer(null));
    await flush();
    await submit();
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workerPermissionMode');
  });
});

describe('OrcaWorkerModal saved roles', () => {
  const LIGHTING: OrcaWorkerRoleEntry = {
    role: 'Lighting',
    task: 'Find the dark spots',
    permission: 'bypassPermissions',
    model: { agent: 'codex', agentDeviceId: null, model: 'gpt-x', effort: 'high', fast: true, providerId: 'openai' },
  };
  const SAVED: OrcaWorkerRoleEntry[] = [LIGHTING, { role: 'tester', task: 'Run the suite' }, { role: 'reviewer' }];
  const PREFERENCE = {
    defaultMode: 'auto',
    override: null,
    canSkipFullAccessConfirmation: true,
    followsLeadPermissionDefault: true,
  } as const;
  const chips = () => [...container.querySelectorAll<HTMLButtonElement>('.nara-orca-role-chip')];
  const chip = (label: string) => chips().find((button) => button.textContent === label) ?? null;
  const active = () => q('.nara-orca-role-chip.active')?.textContent;
  const task = () => q<HTMLTextAreaElement>('.nara-orca-task-textarea')!;
  const model = () => q<HTMLSelectElement>('.nara-orca-task-toolbar > .nara-orca-select')!;
  const permission = () => q('.nara-orca-perm-btn > span')!.textContent;
  const remove = async () => {
    await click(q('.nara-orca-role-remove'));
    await click([...document.querySelectorAll('.nara-confirm-dialog .nara-btn-danger')].at(-1)!);
  };
  const type = async (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
  };
  const open = async (
    roles: readonly OrcaWorkerRoleEntry[] = SAVED,
    preference: Awaited<ReturnType<typeof api.getOrcaWorkerPermission>> = PREFERENCE,
  ) => {
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue(roles);
    vi.mocked(api.getOrcaWorkerPermission).mockResolvedValue(preference);
    const view = setup({ project: false, dialogue: false, modelGroup: true });
    await flush();
    return view;
  };

  it('opens with the last role, its task and its model, and creates the Worker with them', async () => {
    const { onCreateWorker } = await open();
    expect(active()).toBe('Lighting');
    expect(task().value).toBe('Find the dark spots');
    expect(model().selectedOptions[0]!.textContent).toBe('gpt-x · High · Fast');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({
      role: 'Lighting',
      agent: 'codex',
      initialTask: 'Find the dark spots',
      model: 'gpt-x',
      providerId: 'openai',
      effort: 'high',
      fast: true,
      agentDeviceId: null,
    });
  });

  it('sends the speed of a plugin engine as a preference', async () => {
    const { onCreateWorker } = await open([
      {
        ...LIGHTING,
        model: undefined,
        pluginEngine: { agentDeviceId: null, model: 'm', effort: 'high', fast: true, providerId: 'acp-plugin:demo:main' },
      },
    ]);
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ agent: 'acp', model: 'm', carriedFast: true });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('fast');
  });

  it('gives the permission of a role only when the role is picked, or when the default was changed', async () => {
    await open();
    expect(permission()).toBe('Default (Auto)');
    await click(chip('Test'));
    await click(chip('Lighting'));
    expect(permission()).toBe('Full access');
    act(() => root.unmount());
    root = createRoot(container);
    await open(SAVED, { ...PREFERENCE, override: 'auto' });
    expect(permission()).toBe('Full access');
  });

  it('takes no permission from the role that follows a removed one', async () => {
    const { onCreateWorker } = await open([{ role: 'tester' }, LIGHTING], { ...PREFERENCE, override: 'auto' });
    await remove();
    expect(active()).toBe('Lighting');
    expect(task().value).toBe('Find the dark spots');
    expect(permission()).toBe('Auto');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ workerPermissionMode: 'auto' });
  });

  it('changes nothing in the form when the computer comes back with other roles', async () => {
    const { onCreateWorker, renderRunners } = await open();
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue([{ role: 'Lighting', task: 'Other', permission: 'bypassPermissions' }]);
    renderRunners([{ ...RUNNERS[0]!, online: false }, ...RUNNERS.slice(1)]);
    await flush();
    renderRunners(RUNNERS);
    await flush();
    expect(chips()).toHaveLength(1);
    expect(task().value).toBe('Find the dark spots');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ model: 'gpt-x', effort: 'high' });
  });

  it('sends the model group of a role with its effort', async () => {
    vi.mocked(api.getModelGroups).mockResolvedValue([{ id: 'daily', name: 'Daily work' }]);
    const { onCreateWorker } = await open([{ role: 'Planner', modelGroup: 'daily', routeTaskEffort: 'high' }]);
    expect(model().selectedOptions[0]!.textContent).toBe('Daily work · High');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ modelGroup: 'daily', routeTaskEffort: 'high' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('model');
  });

  it('changes the task with the role unless it was edited', async () => {
    await open();
    await click(chip('Test'));
    expect(task().value).toBe('Run the suite');
    await click(chip('Review'));
    expect(task().value).toBe('');
    await type(task(), 'My own words');
    await click(chip('Test'));
    expect(task().value).toBe('My own words');
  });

  it('keeps what was typed when the roles arrive late', async () => {
    let answer!: (roles: readonly OrcaWorkerRoleEntry[]) => void;
    vi.mocked(api.getOrcaWorkerRoles).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    setup({ project: false, dialogue: false });
    await flush();
    await type(task(), 'Already typing');
    act(() => answer(SAVED));
    await flush();
    expect(task().value).toBe('Already typing');
    expect(active()).toBe('Review');
    expect(chip('Lighting')).not.toBeNull();
  });

  it('remembers a role that was used before the roles arrived, and leaves the form alone', async () => {
    let answer!: (roles: readonly OrcaWorkerRoleEntry[]) => void;
    vi.mocked(api.getOrcaWorkerRoles).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { onCreateWorker } = setup({ project: false, dialogue: false });
    let created!: () => void;
    onCreateWorker.mockReturnValue(new Promise((resolve) => (created = () => resolve(undefined))));
    await flush();
    await submit();
    act(() => answer(SAVED));
    await flush();
    expect(active()).toBe('Review');
    act(() => created());
    await flush();
    expect(api.applyOrcaWorkerRoles).toHaveBeenCalledExactlyOnceWith('dev-1', { kind: 'remember', role: 'reviewer' });
  });

  it.each(['before', 'after'])('keeps Auto that was picked %s a Lead with full access is known', async (when) => {
    let answer!: (value: typeof PREFERENCE) => void;
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue([{ role: 'reviewer' }, { role: 'tester', permission: 'auto' }]);
    vi.mocked(api.getOrcaWorkerPermission).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    setup({ project: false, dialogue: false }, undefined, RUNNERS, { ...LEAD, permissionMode: 'bypassPermissions' });
    if (when === 'after') act(() => answer(PREFERENCE));
    await flush();
    act(() => {
      const select = q<HTMLSelectElement>('.nara-orca-perm-btn select')!;
      select.value = 'auto';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(chip('Test'));
    act(() => answer(PREFERENCE));
    await flush();
    expect(permission()).toBe('Auto');
  });

  it('waits for the permission of the computer before it uses the one of a role', async () => {
    let answer!: (value: typeof PREFERENCE) => void;
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue([{ role: 'reviewer' }, { role: 'tester', permission: 'auto' }]);
    vi.mocked(api.getOrcaWorkerPermission).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { onCreateWorker } = setup({ project: false, dialogue: false }, undefined, RUNNERS, {
      ...LEAD,
      permissionMode: 'bypassPermissions',
    });
    await flush();
    await click(chip('Test'));
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    act(() => answer(PREFERENCE));
    await flush();
    await submit();
    expect(onCreateWorker).toHaveBeenCalled();
  });

  it.each([
    ['', false, 'GPT X · OpenAI', 0],
    ['high', 'ultrafast', 'GPT X · OpenAI · High · Ultrafast', 1],
  ] as const)('still offers the plain model next to one saved with %s %s', async (effort, fast, label, plain) => {
    catalogState.catalog = buildModelPickerCatalog({
      deviceId: 'dev-1',
      workdirs: [],
      agents: [{ id: 'codex', name: 'Codex' }],
      providers: [{
        id: 'openai', name: 'OpenAI', connected: true, agents: ['codex'],
        routing: { codex: { wireProtocol: 'openai-responses' } },
        models: { codex: [{ id: 'gpt-x', name: 'GPT X', efforts: [] }] },
      }],
    });
    await open([
      { role: 'tester', model: { agent: 'codex', agentDeviceId: null, model: 'gpt-x', effort, fast, providerId: 'openai' } },
    ]);
    const options = [...q<HTMLSelectElement>('select[aria-label="Model"]')!.options];
    expect(options.find((option) => option.value === 'role')?.textContent).toBe(label);
    expect(options.filter((option) => option.value === 'codex|gpt-x|openai')).toHaveLength(plain);
  });

  it('keeps a role that was pressed while the roles were on their way', async () => {
    let answer!: (value: OrcaWorkerRoleEntry[]) => void;
    vi.mocked(api.getOrcaWorkerRoles).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    setup({ project: false, dialogue: false });
    await flush();
    const pressed = active()!;
    await click(chip(pressed));
    await act(async () => answer([{ role: 'tester', task: 'Run everything' }, { role: 'reviewer' }]));
    await flush();
    expect(active()).toBe(pressed);
  });

  it('gives a Worker of an SSH Lead no permission that nobody picked', async () => {
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue([{ role: 'tester', permission: 'bypassPermissions' }]);
    const lead = { ...LEAD, remoteHostId: 'ssh-1' } as UnifiedThread;
    const { onCreateWorker } = setup({ project: false, dialogue: false }, undefined, RUNNERS, lead);
    await flush();
    expect(active()).toBe('Test');
    await submit();
    expect(onCreateWorker).toHaveBeenCalled();
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('workerPermissionMode');
  });

  it('remembers the role after the Worker exists and does not mind a refusal', async () => {
    vi.mocked(api.applyOrcaWorkerRoles).mockRejectedValue(new Error('[PRECONDITION_FAILED] worker-prefs-window-unavailable'));
    const { onCreateWorker } = await open();
    onCreateWorker.mockRejectedValueOnce(new Error('No'));
    await submit();
    expect(api.applyOrcaWorkerRoles).not.toHaveBeenCalled();
    await click(chip('Test'));
    await submit();
    expect(api.applyOrcaWorkerRoles).toHaveBeenCalledExactlyOnceWith('dev-1', {
      kind: 'remember',
      role: 'tester',
      task: 'Run the suite',
    });
    expect(q('.nara-orca-modal-error')).toBeNull();
  });

  it.each(['answers', 'refuses'] as const)('drops the saved model of a role when Default is chosen and the computer %s', async (forget) => {
    if (forget === 'refuses') vi.mocked(api.applyOrcaWorkerRoles).mockRejectedValueOnce(new Error('No'));
    const { onCreateWorker } = await open([
      {
        role: 'tester',
        permission: 'auto',
        model: { agent: 'codex', agentDeviceId: null, model: 'gpt-x', effort: '', fast: false, providerId: 'openai' },
      },
    ]);
    const model = q<HTMLSelectElement>('select[aria-label="Model"]')!;
    expect(model.value).toBe('role');
    act(() => {
      model.value = '';
      model.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await submit();
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('model');
    expect(vi.mocked(api.applyOrcaWorkerRoles).mock.calls).toEqual([
      ['dev-1', { kind: 'forget', role: 'tester' }],
      ['dev-1', { kind: 'remember', role: 'tester', permission: 'auto' }],
    ]);
  });

  it('removes a role after a confirmation', async () => {
    await open();
    await click(q('.nara-orca-role-remove'));
    expect(api.applyOrcaWorkerRoles).not.toHaveBeenCalled();
    await click([...document.querySelectorAll('.nara-confirm-dialog .nara-btn-secondary')].at(-1)!);
    expect(chip('Lighting')).not.toBeNull();
    await remove();
    expect(api.applyOrcaWorkerRoles).toHaveBeenCalledExactlyOnceWith('dev-1', { kind: 'forget', role: 'Lighting' });
    expect(chips().map((button) => button.textContent)).toEqual(['Test', 'Review']);
    expect(active()).toBe('Test');
    expect(task().value).toBe('Run the suite');
  });

  it('keeps the role and says why when the computer cannot forget it', async () => {
    await open();
    vi.mocked(api.applyOrcaWorkerRoles).mockRejectedValue(new Error('[PRECONDITION_FAILED] worker-prefs-window-unavailable'));
    await remove();
    expect(chip('Lighting')).not.toBeNull();
    expect(container.textContent).toContain('Open the Cindy main window');
    expect(api.getOrcaWorkerRoles).toHaveBeenCalledTimes(2);
  });

  it('offers a new role when none is left', async () => {
    await open([LIGHTING]);
    await remove();
    expect(chips()).toHaveLength(0);
    expect(q('.nara-orca-role-custom-input')).not.toBeNull();
  });

  it('shows only the built-in roles of a computer that shares none, and asks it nothing', async () => {
    const { onCreateWorker } = setup({ project: false, dialogue: false });
    await flush();
    expect(chips().map((button) => button.textContent)).toEqual(['Review', 'Develop', 'Test']);
    expect(q('.nara-orca-role-remove')).toBeNull();
    await submit();
    expect(onCreateWorker).toHaveBeenCalled();
    expect(api.applyOrcaWorkerRoles).not.toHaveBeenCalled();
  });
});

describe('OrcaWorkerModal model groups', () => {
  const GROUPS = [{ id: 'daily', name: 'Daily work' }, { id: 'deep', name: 'Hard problems' }];
  const model = () => q<HTMLSelectElement>('.nara-orca-task-toolbar > .nara-orca-select')!;
  const groups = () => [...model().querySelectorAll('optgroup option')].map((option) => option.textContent);
  const shown = () => model().selectedOptions[0]!.textContent;
  const choose = async (value: string) => {
    act(() => {
      model().value = value;
      model().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
  };
  const open = async (modelGroup: boolean, roles: readonly OrcaWorkerRoleEntry[] = [{ role: 'tester' }]) => {
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue(roles);
    vi.mocked(api.getModelGroups).mockResolvedValue(GROUPS);
    const view = setup({ project: false, dialogue: false, modelGroup });
    await flush();
    return view;
  };

  it('creates a Worker with a group, names no model, and remembers the group with the role', async () => {
    const { onCreateWorker } = await open(true);
    expect(groups()).toEqual(['Daily work', 'Hard problems']);
    await choose('group|deep');
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ modelGroup: 'deep' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('model');
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('agentDeviceId');
    expect(api.applyOrcaWorkerRoles).toHaveBeenCalledWith('dev-1', {
      kind: 'remember',
      role: 'tester',
      modelGroup: 'deep',
    });
  });

  it('asks only computers that can give a group to a Worker', async () => {
    await open(false);
    expect(groups()).toEqual([]);
    expect(api.getModelGroups).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(container);
    vi.mocked(api.getModelGroups).mockClear();
    await open(true);
    await selectDevice('dev-2');
    expect(groups()).toEqual([]);
    expect(api.getModelGroups).toHaveBeenCalledExactlyOnceWith('dev-1');
  });

  it('waits for the groups before it uses the one of a role', async () => {
    let answer!: (groups: typeof GROUPS) => void;
    vi.mocked(api.getOrcaWorkerRoles).mockResolvedValue([{ role: 'tester', modelGroup: 'gone' }]);
    vi.mocked(api.getModelGroups).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { onCreateWorker } = setup({ project: false, dialogue: false, modelGroup: true });
    await flush();
    await submit();
    expect(onCreateWorker).not.toHaveBeenCalled();
    await act(async () => answer(GROUPS));
    await submit();
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('modelGroup');
  });

  it('keeps a picked model when the group of the next role is gone', async () => {
    const { onCreateWorker } = await open(true, [{ role: 'reviewer' }, { role: 'tester', modelGroup: 'gone' }]);
    await choose('group|deep');
    await click([...container.querySelectorAll('.nara-orca-role-chip')].find((chip) => chip.textContent === 'Test')!);
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ role: 'tester', modelGroup: 'deep' });
  });

  it('leaves out a deleted group and keeps the model saved with it', async () => {
    const { onCreateWorker } = await open(true, [
      {
        role: 'tester',
        model: {
          agent: 'codex',
          agentDeviceId: null,
          model: 'gpt-x',
          effort: '',
          fast: false,
          providerId: 'openai',
          modelGroup: 'gone',
          routeTaskEffort: 'high',
        },
      },
    ]);
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ model: 'gpt-x' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('modelGroup');
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('routeTaskEffort');
  });

  it('leaves out the group of a role when the computer can no longer use it', async () => {
    const { onCreateWorker } = await open(false, [
      {
        role: 'tester',
        model: { agent: 'codex', agentDeviceId: null, model: 'gpt-x', effort: '', fast: false, providerId: 'openai', modelGroup: 'daily' },
      },
      { role: 'reviewer', modelGroup: 'daily' },
    ]);
    await submit();
    expect(sentOptions(onCreateWorker)).toMatchObject({ model: 'gpt-x' });
    expect(sentOptions(onCreateWorker)).not.toHaveProperty('modelGroup');
    await click([...container.querySelectorAll('.nara-orca-role-chip')].find((chip) => chip.textContent === 'Review')!);
    expect(shown()).toBe('Default (Claude Code)');
  });

  it('names the group of a role once, and drops it when the computer has it no more', async () => {
    await open(true, [{ role: 'tester', modelGroup: 'daily' }, { role: 'reviewer', modelGroup: 'gone' }]);
    expect(shown()).toBe('Daily work');
    expect(groups()).toEqual(['Hard problems']);
    await click([...container.querySelectorAll('.nara-orca-role-chip')].find((chip) => chip.textContent === 'Review')!);
    expect(shown()).toBe('Default (Claude Code)');
  });
});
