// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STUDIO } from '../../../test/botGroupHost';
import { api } from '../api';
import { createDemoBotGroups } from '../dev/demoBotGroups';
import { I18nProvider } from '../i18n';
import type { BuddyProfile } from '../types';
import { BuddyCreation } from './BuddyCreation';

const clara = {
  id: 'runner-studio::bot-clara',
  botId: 'bot-clara',
  executorId: STUDIO.deviceId,
  name: 'Clara',
} as BuddyProfile;

describe('creating a group chat', () => {
  const demo = () =>
    createDemoBotGroups('default', () => undefined, () => [{ id: 'bot-clara', name: 'Clara' }]);
  let groups: ReturnType<typeof demo>;
  let container: HTMLDivElement;
  let root: Root;
  const onCreated = vi.fn();

  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)!;
  const press = async (name: string) => {
    await act(async () => button(name).click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  };
  const open = async (name: string) => {
    await act(async () =>
      root.render(
        <I18nProvider>
          <BuddyCreation
            kind="group"
            targets={[{ deviceId: STUDIO.deviceId, buddy: true, group: true }]}
            runners={[STUDIO]}
            buddies={[clara]}
            onCreated={onCreated}
            onClose={() => undefined}
          />
        </I18nProvider>,
      ),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.nara-create-members button')!.click(),
    );
    await press('Next');
    const field = document.querySelector<HTMLInputElement>('.nara-create-name input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, name);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    onCreated.mockClear();
    groups = demo();
    vi.spyOn(api, 'remoteResourceList').mockImplementation(async (id, req) =>
      groups.handleList(id, req),
    );
    vi.spyOn(api, 'remoteResourceGet').mockImplementation(async (id, req) =>
      groups.handleGet(id, req),
    );
    vi.spyOn(api, 'remoteResourceInvoke').mockImplementation(async (id, req) =>
      groups.handleInvoke(id, req),
    );
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    groups.dispose();
    vi.restoreAllMocks();
  });

  it('opens the group although the answer was lost', async () => {
    await open('Reading #offline');
    await press('Create');
    expect(onCreated).toHaveBeenCalledOnce();
    expect(onCreated.mock.calls[0]![0]).toMatchObject({ kind: 'group', name: 'Reading #offline' });
    expect(api.remoteResourceInvoke).toHaveBeenCalledOnce();
  });

  it('tells why a computer refused and lets the user try again', async () => {
    vi.mocked(api.remoteResourceInvoke).mockRejectedValueOnce(
      Object.assign(new Error('[INVALID_PARAMS] MEMBER_UNAVAILABLE'), { deviceAnswered: true }),
    );
    await open('Reading');
    await press('Create');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'One of these buddies is unavailable. Choose another and try again.',
    );
    await press('Create');
    expect(onCreated).toHaveBeenCalledOnce();
  });
});
