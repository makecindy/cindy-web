// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectImportJob } from '@cindy/maker-shared/project-alias-sync';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import type { RunnerDevice } from '../types';
import { ProjectImports } from './ProjectImports';

const device = { deviceId: 'mac', name: 'Mac', online: true, remoteControlEnabled: true } as RunnerDevice;
const cloning: ProjectImportJob = {
  id: 'job-1',
  name: 'app',
  icon: null,
  repositoryUrl: 'https://host/app.git',
  directory: '/work/app',
  status: 'cloning',
  startedAt: 1,
  updatedAt: 1,
  progress: { phase: 'receiving', percent: 40 },
};
let container: HTMLDivElement;
let root: Root;
const onActed = vi.fn();

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem('nara_locale', 'en');
  container = document.createElement('div');
  root = createRoot(container);
  onActed.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  localStorage.clear();
  vi.restoreAllMocks();
});
const render = (job: Partial<ProjectImportJob> = {}, patch: Partial<RunnerDevice> = {}) =>
  act(async () =>
    root.render(
      <I18nProvider>
        <ProjectImports imports={[{ device: { ...device, ...patch }, job: { ...cloning, ...job } }]} onActed={onActed} />
      </I18nProvider>,
    ),
  );
const buttons = () => [...container.querySelectorAll('button')].map((el) => el.getAttribute('aria-label'));
const click = (label: string) =>
  act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}: app"]`)!.click());

it('shows how far a clone is and lets it be cancelled', async () => {
  const actOn = vi.spyOn(api, 'actOnProjectImport').mockResolvedValue(undefined);
  await render();
  expect(container.textContent).toContain('Receiving 40%');
  expect(container.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('40');
  await click('Cancel clone');
  expect(actOn).toHaveBeenCalledWith('mac', 'job-1', 'cancel');
  expect(onActed).toHaveBeenCalledWith('mac');
  await render({ status: 'cancelling' });
  expect(buttons()).toEqual([]);
});

it('says why a clone failed and what git said, without a secret', async () => {
  const actOn = vi.spyOn(api, 'actOnProjectImport').mockRejectedValue(new Error('timed out'));
  await render({
    status: 'failed',
    errorCode: 'auth_failed',
    errorDetail: "fatal: Authentication failed for 'https://bob:s3cret@host/app.git'",
  });
  expect(container.textContent).toContain('Git authentication failed.');
  expect(container.textContent).toContain("fatal: Authentication failed for 'https://host/app.git'");
  expect(buttons()).toEqual(['Retry clone: app', 'Dismiss: app']);
  await click('Retry clone');
  expect(actOn).toHaveBeenCalledWith('mac', 'job-1', 'retry');
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  // The device may have started it all the same.
  expect(onActed).toHaveBeenCalledWith('mac');
});

it('does not pass for running on a device that is away', async () => {
  await render({}, { online: false });
  expect(container.textContent).toContain('Mac is offline');
  expect(container.querySelector('.nara-working-light, [role="progressbar"]')).toBeNull();
  expect(container.querySelector('button')!.disabled).toBe(true);
});

it('leaves a finished clone to the project list', async () => {
  await render({ status: 'completed' });
  expect(container.innerHTML).toBe('');
});
