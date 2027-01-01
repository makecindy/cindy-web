// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteActionInvokeRequest, RemoteResourceGetRequest } from '@cindy/device-link';

const { remoteResourceGet, remoteResourceInvoke } = vi.hoisted(() => ({
  remoteResourceGet: vi.fn(),
  remoteResourceInvoke: vi.fn(),
}));
vi.mock('../api', () => ({ api: { remoteResourceGet, remoteResourceInvoke } }));

import { I18nProvider } from '../i18n';
import { BuddyProjects } from './BuddyProjects';

const ROOT = 'settings:bot-1/projects';

describe('BuddyProjects', () => {
  let container: HTMLDivElement;
  let root: Root;
  let projects: Array<{ id: string; name: string; linked: boolean }>;
  let buddyActive: boolean;

  const get = async (_deviceId: string, { ref }: RemoteResourceGetRequest) => {
    const base = { ref, revision: 'r', display: { title: '' }, links: [] };
    if (ref.id === ROOT) {
      const entries = projects.map(({ id, name, linked }) => ({
        id,
        title: `${linked ? '✓ ' : ''}${name}`,
        resourceId: `${ROOT}/${id}`,
      }));
      return { ...base, blocks: [{ id: 'projects', primitive: 'list', fallbackMarkdown: '', data: { entries } }] };
    }
    const project = projects.find((item) => ref.id === `${ROOT}/${item.id}`);
    if (!project) throw new Error('[IPC_ERROR] [NOT_FOUND] Project unavailable');
    const actionId = `grant-${project.id}`;
    return {
      ...base,
      blocks: [
        { id: 'project', primitive: 'form', fallbackMarkdown: '', data: { actionId, values: { linked: project.linked } } },
      ],
      actions: [{ id: actionId, label: '', disabled: !buddyActive }],
    };
  };
  const invoke = async (_deviceId: string, request: RemoteActionInvokeRequest) => {
    const project = projects.find((item) => request.actionId === `grant-${item.id}`)!;
    project.linked = request.input!.linked as boolean;
    return { effects: [] };
  };

  const render = (shown = true) =>
    act(async () => {
      root.render(
        <I18nProvider>
          <BuddyProjects
            executorId="dev-1"
            botId="bot-1"
            buddyName="Clara"
            deviceName="Studio"
            active={shown}
            online
            describeError={(code) => `error:${code}`}
            trackWork={() => undefined}
          />
        </I18nProvider>,
      );
    });
  const linkedNames = () =>
    [...container.querySelectorAll('.nara-buddy-projects li > span')].map((el) => el.textContent);
  const select = () => container.querySelector('select')!;
  const addButton = () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Add')!;
  const alert = () => container.querySelector('[role="alert"] span')?.textContent ?? null;
  const choose = (id: string) =>
    act(async () => {
      select().value = id;
      select().dispatchEvent(new Event('change', { bubbles: true }));
    });
  const click = (el: Element) => act(async () => (el as HTMLElement).click());

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.clearAllMocks();
    projects = [
      { id: 'docs', name: 'Docs', linked: true },
      { id: 'site', name: 'Website', linked: false },
    ];
    buddyActive = true;
    remoteResourceGet.mockImplementation(get);
    remoteResourceInvoke.mockImplementation(invoke);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('says who gets access to what, and links a project only on the button', async () => {
    await render();
    expect(container.textContent).toContain('Clara can use the files of these projects on Studio');
    expect(linkedNames()).toEqual(['Docs']);
    expect(addButton().disabled).toBe(true);
    await choose('site');
    expect(remoteResourceInvoke).not.toHaveBeenCalled();
    await click(addButton());
    expect(remoteResourceInvoke.mock.calls[0]![1]).toMatchObject({
      actionId: 'grant-site',
      resourceRef: { id: `${ROOT}/site` },
      input: { linked: true },
    });
    expect(linkedNames()).toEqual(['Docs', 'Website']);
    await click(container.querySelector('[aria-label="Remove Docs"]')!);
    expect(linkedNames()).toEqual(['Website']);
  });

  it('shows whether access was given when the answer is lost', async () => {
    await render();
    remoteResourceInvoke.mockImplementationOnce(async (deviceId, request) => {
      await invoke(deviceId, request);
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    });
    await choose('site');
    await click(addButton());
    expect(linkedNames()).toEqual(['Docs', 'Website']);
    expect(alert()).toBeNull();

    remoteResourceInvoke.mockRejectedValueOnce(Object.assign(new Error('timed out'), { code: 'TIMEOUT' }));
    await click(container.querySelector('[aria-label="Remove Website"]')!);
    expect(linkedNames()).toEqual(['Docs', 'Website']);
    expect(alert()).toBe('error:TIMEOUT');
    expect(remoteResourceInvoke).toHaveBeenCalledTimes(2);
  });

  it('tells the mark of a linked project from a name that starts like it', async () => {
    projects = [
      { id: 'done', name: '✓ Done', linked: false },
      { id: 'old', name: '✓ Old', linked: true },
    ];
    await render();
    expect(linkedNames()).toEqual(['✓ Old']);
    await choose('done');
    expect(select().selectedOptions[0]!.textContent).toBe('✓ Done');
    await click(addButton());
    expect(linkedNames()).toEqual(['✓ Done', '✓ Old']);
  });

  it('does not touch a project that is gone or a buddy that cannot be changed', async () => {
    await render();
    await choose('site');
    buddyActive = false;
    await click(addButton());
    expect(alert()).toBe('error:PRECONDITION_FAILED');
    projects.pop();
    await click(addButton());
    expect(alert()).toBe('Directory unavailable');
    expect(remoteResourceInvoke).not.toHaveBeenCalled();
    // The tab stays mounted while another one is open.
    await render(false);
    await render();
    expect(alert()).toBeNull();
  });
});
