// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectImportJob } from '@cindy/maker-shared/project-alias-sync';

import { api } from './api';
import type { RunnerDevice, RunnerProjectCatalog } from './types';
import { useProjectImports } from './useProjectImports';

const clock = vi.hoisted(() => ({ now: 1 }));
vi.mock('./useMinuteClock', () => ({ useMinuteClock: () => clock.now }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mac = { deviceId: 'mac', name: 'Mac', online: true, remoteControlEnabled: true } as RunnerDevice;
const old = { ...mac, deviceId: 'old' };
const catalogs = new Map(
  [
    ['mac', 12],
    ['old', 11],
  ].map(([deviceId, settingsVersion]) => [
    deviceId as string,
    { deviceId, directories: [], settings: { settingsVersion } } as unknown as RunnerProjectCatalog,
  ]),
);
const job = (id: string, startedAt = 1): ProjectImportJob => ({
  id,
  name: id,
  icon: null,
  repositoryUrl: 'https://host/app.git',
  directory: `/work/${id}`,
  status: 'cloning',
  startedAt,
  updatedAt: startedAt,
});

describe('useProjectImports', () => {
  let root: Root;
  let page: ReturnType<typeof useProjectImports>;
  let reads: Array<{ deviceId: string; resolve: (jobs: ProjectImportJob[]) => void }>;
  let emit: (event: unknown) => void;

  function Probe(props: { scope: string; runners: RunnerDevice[] }) {
    page = useProjectImports({ enabled: true, catalogs, ...props });
    return null;
  }
  const render = (scope: string, runners: RunnerDevice[]) =>
    act(async () => root.render(<Probe scope={scope} runners={runners} />));
  const push = (jobs: ProjectImportJob[]) =>
    act(async () =>
      emit({
        type: 'remote-push',
        data: { deviceId: 'mac', channel: 'sidebar-settings:project-imports-changed', payload: { jobs } },
      }),
    );
  const answer = (index: number, jobs: ProjectImportJob[]) => act(async () => reads[index]!.resolve(jobs));
  const shown = () => page.imports.map(({ device, job: { id } }) => `${device.deviceId}:${id}`);

  beforeEach(() => {
    reads = [];
    vi.spyOn(api, 'listProjectImports').mockImplementation(
      (deviceId) => new Promise((resolve) => reads.push({ deviceId, resolve })),
    );
    vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
      emit = listener as (event: unknown) => void;
      return () => undefined;
    });
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it('comes back with clones that started elsewhere, and asks no device that has none', async () => {
    await render('user-1', [mac, old]);
    expect(reads.map((read) => read.deviceId)).toEqual(['mac']);
    await answer(0, [job('a', 1), job('b', 2)]);
    expect(shown()).toEqual(['mac:b', 'mac:a']);
  });

  it('keeps an announced list over an answer that was asked for before it', async () => {
    await render('user-1', [mac]);
    await push([job('new')]);
    await answer(0, [job('gone')]);
    expect(shown()).toEqual(['mac:new']);
  });

  it('takes the answer to the last question, whichever comes first', async () => {
    await render('user-1', [mac]);
    act(() => page.reload('mac'));
    await answer(0, [job('before')]);
    expect(shown()).toEqual([]);
    await answer(1, [job('after')]);
    expect(shown()).toEqual(['mac:after']);
  });

  it('does not let a late announcement bring a clone back to life', async () => {
    await render('user-1', [mac]);
    await push([{ ...job('a'), status: 'failed', updatedAt: 9 }]);
    await push([{ ...job('a'), updatedAt: 5 }]);
    expect(page.imports[0]!.job.status).toBe('failed');
  });

  it('asks again every minute, in case an announcement got lost', async () => {
    await render('user-1', [mac]);
    await answer(0, [job('a')]);
    clock.now += 1;
    await render('user-1', [mac]);
    await answer(1, []);
    expect(shown()).toEqual([]);
  });

  it('keeps the last list while a device is away and reads it again when it is back', async () => {
    await render('user-1', [mac]);
    await answer(0, [job('a')]);
    await render('user-1', [{ ...mac, online: false }]);
    expect(shown()).toEqual(['mac:a']);
    await render('user-1', [mac]);
    await answer(1, []);
    expect(shown()).toEqual([]);
  });

  it('drops what belongs to another account, also an answer still on its way', async () => {
    await render('user-1', [mac]);
    await push([job('a')]);
    await render('user-2', [mac]);
    expect(shown()).toEqual([]);
    await answer(0, [job('late')]);
    expect(shown()).toEqual([]);
    await answer(1, [job('own')]);
    expect(shown()).toEqual(['mac:own']);
  });
});
