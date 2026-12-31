// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelFavoriteMutation } from '@cindy/device-link';

const applyModelFavorite = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({ api: { applyModelFavorite } }));

import { I18nProvider } from '../i18n';
import {
  buildModelPickerCatalog,
  favoriteMutation,
  reconcileModelSelection,
  resolveSelectedModel,
  selectionForItem,
  usesUnavailableSourceCopy,
  type ModelSelectionState,
} from '../modelPicker';
import type { NaraModelFavorite, RunnerMetaResponse } from '../types';
import { ModelPicker } from './ModelPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const claude = {
  id: 'anthropic',
  name: 'Claude',
  connected: true,
  remoteInvocationEnabled: true,
  agents: ['claude-code'],
  routing: { 'claude-code': { wireProtocol: 'anthropic-messages' } },
  models: {
    'claude-code': [
      { id: 'opus', name: 'Opus', group: 'anthropic', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', supportsFastMode: true, contextWindow: 200_000 },
      { id: 'sonnet', name: 'Sonnet', group: 'anthropic', efforts: ['medium'], defaultEffort: 'medium', contextWindow: 200_000 },
    ],
  },
};

const OPUS: NaraModelFavorite = { uid: 'fav-1', providerId: 'anthropic', modelId: 'opus', agent: 'cc', effort: 'medium' };
const SONNET: NaraModelFavorite = { uid: 'fav-2', providerId: 'anthropic', modelId: 'sonnet', agent: 'cc', effort: 'medium' };

const metaWith = (favorites: NaraModelFavorite[], extra: Partial<RunnerMetaResponse> = {}): RunnerMetaResponse => ({
  deviceId: 'studio',
  workdirs: [],
  agents: [{ id: 'claude-code', name: 'Claude Code' }],
  providers: [claude],
  favorites,
  favoritesLoaded: true,
  pluginEngines: [],
  remoteCatalogs: [],
  ...extra,
});

describe('model favorites', () => {
  it('names each source the way the computer stores it, and skips sources it cannot store', () => {
    const engine = {
      providerId: 'acp-plugin:example.cli:gemini',
      name: 'Gemini CLI',
      availability: { state: 'available' },
      remoteInvocationEnabled: true,
      models: [{ id: 'flash', displayName: 'Flash', efforts: [] }],
      permissionModes: [],
      defaultPermissionMode: 'default',
    };
    const share = (deviceId: string, providerId: string) => ({
      deviceId,
      deviceName: 'Shared',
      isShare: true,
      favoriteSource: { shareId: 's1', memberId: 'm1', providerId, owner: { region: 'global' as const } },
      providers: [claude],
      pluginEngines: [],
    });
    const catalog = buildModelPickerCatalog(
      metaWith([], {
        pluginEngines: [engine] as never,
        remoteCatalogs: [
          { deviceId: 'laptop', deviceName: 'Laptop', providers: [claude], pluginEngines: [] },
          share('share:s1', 'anthropic'),
          share('share:s2', 'another-provider'),
        ],
      }),
    );
    const added = (id: string) => {
      const item = catalog.allItems.find((row) => row.id === id)!;
      const mutation = favoriteMutation(catalog, item, selectionForItem(item));
      return mutation?.kind === 'add' ? mutation.item : null;
    };
    expect(added('model:anthropic:sonnet')).toEqual({ providerId: 'anthropic', modelId: 'sonnet', agent: 'cc', effort: 'medium' });
    expect(added('plugin:acp-plugin:example.cli:gemini:flash')).toEqual({ providerId: 'acp-plugin:example.cli:gemini', modelId: 'flash', agent: 'cc' });
    expect(added('remote:laptop:anthropic:sonnet')?.providerId).toBe('agent-device-favorite:["laptop","anthropic"]');
    expect(added('remote:share:s1:anthropic:sonnet')?.providerId).toBe('provider-share-favorite:["s1","m1","anthropic","global"]');
    expect(added('remote:share:s2:anthropic:sonnet')).toBeNull();
  });

  it('keeps the chosen model, effort and speed when its favorite is removed', () => {
    const before = buildModelPickerCatalog(metaWith([{ ...OPUS, uid: 'fav:1' }, SONNET]));
    const chosen: ModelSelectionState = { ...selectionForItem(before.primaryItems[0]!), effort: 'high', speed: true };
    const after = buildModelPickerCatalog(metaWith([SONNET]));
    for (const selection of [chosen, reconcileModelSelection(chosen, after)]) {
      expect(resolveSelectedModel(selection, after)).toMatchObject({
        item: { id: 'model:anthropic:opus' },
        harness: { id: 'claude-code' },
        effort: 'high',
        speed: true,
      });
    }
    const elsewhere = buildModelPickerCatalog(metaWith([SONNET], { deviceId: 'laptop' }));
    expect(resolveSelectedModel(chosen, elsewhere)).toBeNull();
  });

  it('keeps the choice when the removed favorite came from a provider the user hid', () => {
    const openai = { ...claude, id: 'openai', name: 'OpenAI' };
    const withFavorites = (favorites: NaraModelFavorite[]) =>
      buildModelPickerCatalog(metaWith(favorites, { providers: [{ ...claude, hidden: true }, openai] }));
    const chosen: ModelSelectionState = {
      ...selectionForItem(withFavorites([OPUS]).primaryItems[0]!),
      effort: 'high',
      speed: true,
    };
    const after = withFavorites([]);
    expect(after.allItems.map((item) => item.providerId)).toEqual(['openai', 'openai']);
    const kept = reconcileModelSelection(chosen, after);
    expect(kept).toEqual(chosen);
    for (const selection of [kept, { ...kept!, effort: 'low' }]) {
      expect(resolveSelectedModel(selection, after)).toMatchObject({
        item: { providerId: 'anthropic', modelId: 'opus' },
        harness: { id: 'claude-code' },
        effort: selection!.effort,
        speed: true,
      });
    }
  });

  it('still asks before another computer stands in when the favorite that chose it is gone', () => {
    const remoteOpus: NaraModelFavorite = { ...OPUS, providerId: 'agent-device-favorite:["laptop","anthropic"]' };
    const shared = { ...claude, subscriptionAccountKeys: ['anthropic:acct-1'] };
    const withFavorites = (favorites: NaraModelFavorite[]) =>
      buildModelPickerCatalog(
        metaWith(favorites, {
          providers: [
            { ...shared, connected: false, subscriptionAccount: { source: 'oauth', reconnectRequired: true } },
          ],
          remoteCatalogs: [{ deviceId: 'laptop', deviceName: 'Laptop', providers: [shared], pluginEngines: [] }],
        }),
      );
    const before = withFavorites([remoteOpus]);
    const chosen = selectionForItem(before.primaryItems[0]!);
    expect(usesUnavailableSourceCopy(chosen, before)).toBe(true);
    expect(usesUnavailableSourceCopy(chosen, withFavorites([]))).toBe(true);
  });
});

describe('ModelPicker favorite star', () => {
  let container: HTMLDivElement;
  let root: Root;
  let answer: { resolve: () => void; reject: (error: unknown) => void };
  let setMeta: (meta: RunnerMetaResponse) => void;

  function Host({ initial, pick }: { initial: RunnerMetaResponse; pick?: ModelSelectionState }) {
    const [meta, set] = useState(initial);
    setMeta = set;
    const catalog = buildModelPickerCatalog(meta);
    const [selection, setSelection] = useState(pick ?? null);
    return (
      <I18nProvider>
        <ModelPicker catalog={catalog} selection={selection} loading={false} disabled={false} open onSelect={setSelection} />
      </I18nProvider>
    );
  }

  const render = (initial: RunnerMetaResponse, pick?: ModelSelectionState) =>
    act(() => root.render(<Host initial={initial} pick={pick} />));
  const star = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('.nara-model-star')].find((el) =>
      el.getAttribute('aria-label')!.endsWith(`· ${name}`),
    );
  const isOn = (name: string) => star(name)!.getAttribute('aria-label')!.startsWith('Remove');
  const rows = () => [...container.querySelectorAll('.nara-model-row-title')].map((el) => el.textContent);
  const click = (button: HTMLElement, detail = 1) =>
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    });
  const sent = () => applyModelFavorite.mock.calls.map(([, mutation]) => mutation as ModelFavoriteMutation);

  beforeEach(() => {
    applyModelFavorite.mockReset();
    applyModelFavorite.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          answer = { resolve, reject };
        }),
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('adds the choice in use, not the row preset, on the computer the catalog belongs to', () => {
    const initial = metaWith([OPUS]);
    const pick = { ...selectionForItem(buildModelPickerCatalog(initial).primaryItems[0]!), effort: 'high', speed: true as const };
    render(initial, pick);
    expect(isOn('Opus')).toBe(false);
    click(star('Opus')!);
    expect(applyModelFavorite).toHaveBeenCalledWith('studio', {
      kind: 'add',
      item: { providerId: 'anthropic', modelId: 'opus', agent: 'cc', effort: 'high', fast: true },
    });
    act(() => setMeta(metaWith([OPUS, { uid: 'fav-3', providerId: 'anthropic', modelId: 'opus', agent: 'cc', effort: 'high', fast: true }])));
    expect([...container.querySelectorAll('[role="option"]')].map((el) => el.getAttribute('aria-selected'))).toEqual(['false', 'true']);
  });

  it('shows the new state at once, survives another client’s change, and takes a refusal back with its reason', async () => {
    render(metaWith([OPUS, SONNET]));
    click(star('Opus')!);
    expect(sent()).toEqual([{ kind: 'remove', expected: OPUS }]);
    expect(isOn('Opus')).toBe(false);
    expect(rows()).toEqual(['Opus', 'Sonnet']);
    expect(star('Sonnet')!.getAttribute('aria-disabled')).toBe('true');
    click(star('Sonnet')!);
    expect(applyModelFavorite).toHaveBeenCalledTimes(1);

    act(() => setMeta(metaWith([OPUS])));
    expect(isOn('Opus')).toBe(false);

    const refusal = Object.assign(new Error('[IPC_ERROR] [PRECONDITION_FAILED] Favorites were not confirmed'), { code: 'IPC_ERROR' });
    await act(async () => answer.reject(refusal));
    expect(isOn('Opus')).toBe(true);
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe('This favorite has changed. Try again.');
    expect(container.innerHTML).not.toContain('Favorites were not confirmed');
    expect(star('Opus')!.hasAttribute('aria-disabled')).toBe(false);
    expect(applyModelFavorite).toHaveBeenCalledTimes(1);

    click(star('Opus')!);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('moves keyboard focus to the next row and ignores the rest of a double-click', async () => {
    render(metaWith([OPUS, SONNET]));
    // Opening the picker focuses the search field first.
    await act(async () => {
      await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
    });
    act(() => star('Opus')!.focus());
    click(star('Opus')!, 0);
    act(() => setMeta(metaWith([SONNET])));
    await act(async () => answer.resolve());
    expect(document.activeElement?.textContent).toContain('Sonnet');
    click(star('Sonnet')!, 2);
    expect(applyModelFavorite).toHaveBeenCalledTimes(1);
  });

  it('stays on the full list when the first favorite is added there', async () => {
    const pick = { ...selectionForItem(buildModelPickerCatalog(metaWith([])).otherItems[0]!), effort: 'high' };
    render(metaWith([]), pick);
    expect(rows()).toEqual(['Opus', 'Sonnet']);
    click(star('Opus')!);
    act(() => setMeta(metaWith([{ ...OPUS, effort: 'high' }])));
    await act(async () => answer.resolve());
    expect(rows()).toEqual(['Opus', 'Sonnet']);
    expect(container.querySelector('[aria-selected="true"]')?.textContent).toContain('Opus');
    expect(isOn('Opus')).toBe(true);
    act(() => setMeta(metaWith([])));
    expect(rows()).toEqual(['Opus', 'Sonnet']);
  });

  it('still shows a hidden provider’s model after its favorite is removed', async () => {
    const openai = { ...claude, id: 'openai', name: 'OpenAI' };
    const hidden = { providers: [{ ...claude, hidden: true }, openai] };
    const initial = metaWith([OPUS], hidden);
    render(initial, { ...selectionForItem(buildModelPickerCatalog(initial).primaryItems[0]!), effort: 'high' });
    click(star('Opus')!);
    act(() => setMeta(metaWith([], hidden)));
    await act(async () => answer.resolve());
    expect(container.querySelector('.nara-model-pill')!.textContent).toContain('OpusHigh');
    expect(container.querySelector('[aria-selected="true"]')).toBeNull();
  });

  it('has no star when the computer never answered with its favorites', () => {
    render(metaWith([], { favoritesLoaded: false }));
    expect(rows()).toEqual(['Opus', 'Sonnet']);
    expect(container.querySelector('.nara-model-star')).toBeNull();
  });
});
