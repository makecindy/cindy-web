// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { I18nProvider } from '../i18n';
import { buildModelPickerCatalog, selectionForItem } from '../modelPicker';
import { parseModelPrices, type ModelPrice } from '../modelPrices';
import { ProviderUsageScopeContext, type ProviderUsageScope } from '../providerUsageScope';
import { ProviderUsageStore } from '../providerUsageStore';
import type { RunnerMetaResponse } from '../types';
import { ModelPicker } from './ModelPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const provider = (id: string, name: string, models: string[]) => ({
  id,
  name,
  connected: true,
  agents: ['claude-code'],
  routing: { 'claude-code': { wireProtocol: 'anthropic-messages' } },
  models: {
    'claude-code': models.map((model) => ({
      id: model,
      name: `${name} ${model}`,
      group: 'deepseek',
      efforts: ['medium'],
      defaultEffort: 'medium',
    })),
  },
});

const catalog = buildModelPickerCatalog({
  deviceId: 'studio',
  workdirs: [],
  agents: [{ id: 'claude-code', name: 'Claude Code' }],
  providers: [provider('xd', 'Cindy', ['v4', 'constructor']), provider('own-key', 'Own', ['v4'])],
  favorites: [],
  pluginEngines: [],
  remoteCatalogs: [],
} as unknown as RunnerMetaResponse);

describe('parseModelPrices', () => {
  it('keeps only complete prices and leaves an impossible discount out', () => {
    expect(
      parseModelPrices({
        full: { inputUsdPerMtok: 0.56, outputUsdPerMtok: 1.68, costDiscount: 0.2 },
        free: { inputUsdPerMtok: 0, outputUsdPerMtok: 0, costDiscount: 0 },
        half: { inputUsdPerMtok: 3 },
        text: { inputUsdPerMtok: '3', outputUsdPerMtok: '15' },
        negative: { inputUsdPerMtok: -1, outputUsdPerMtok: 2 },
        odd: { inputUsdPerMtok: 1, outputUsdPerMtok: 2, costDiscount: 20 },
        none: null,
      }),
    ).toEqual({
      full: { input: 0.56, output: 1.68, discount: 0.2 },
      free: { input: 0, output: 0 },
      odd: { input: 1, output: 2 },
    });
    expect(parseModelPrices(null)).toEqual({});
  });
});

describe('ModelPicker shows the price a computer names', () => {
  let container: HTMLDivElement;
  let root: Root;
  let scope: ProviderUsageScope;
  let read: ReturnType<typeof vi.spyOn<typeof api, 'readModelPrices'>>;

  const render = (next: Partial<ProviderUsageScope> = {}, homeDeviceId = 'studio') => {
    scope = { ...scope, ...next };
    return act(async () =>
      root.render(
        <I18nProvider>
          <ProviderUsageScopeContext.Provider value={scope}>
            <ModelPicker
              catalog={catalog}
              selection={selectionForItem(catalog.allItems.find((item) => item.providerId === 'xd' && item.modelId === 'v4')!)}
              loading={false}
              disabled={false}
              homeDeviceId={homeDeviceId}
              onSelect={() => {}}
            />
          </ProviderUsageScopeContext.Provider>
        </I18nProvider>,
      ),
    );
  };
  const toggle = () =>
    act(async () => container.querySelector<HTMLButtonElement>('.nara-model-pill')!.click());
  const preview = (name: string) =>
    act(async () => {
      const row = [...container.querySelectorAll<HTMLElement>('.nara-model-row')].find((el) =>
        el.textContent?.includes(name),
      )!;
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
  const detail = () => container.querySelector('.nara-model-right .nara-model-price')?.textContent ?? null;
  const inline = () =>
    container.querySelector('.nara-model-quota-inline .nara-model-price')?.textContent ?? null;

  beforeEach(() => {
    HTMLElement.prototype.scrollTo ??= () => {};
    const store = new ProviderUsageStore({
      readDevice: async () => {
        throw new Error('no usage');
      },
      readOverview: async () => null,
      now: () => Date.now(),
    });
    scope = {
      runners: [
        { deviceId: 'studio', name: 'Studio', online: true },
        { deviceId: 'laptop', name: 'Laptop', online: true },
      ],
      accountScope: 'user-a',
      connect: () => store,
    };
    read = vi.spyOn(api, 'readModelPrices').mockResolvedValue({ v4: { input: 0.0125, output: 1200, discount: 0.2 } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('asks when opened and shows the price as given, only for the models it was given for', async () => {
    await render();
    expect(read).not.toHaveBeenCalled();

    await toggle();
    expect(read.mock.calls).toEqual([['studio']]);
    const line = 'Input $0.0125 · Output $1,200 / million tokens · standard price, 20% discount applies';
    expect(detail()).toBe(line);
    expect(inline()).toBe(`Cindy v4 · ${line}`);

    await preview('Cindy constructor');
    expect(detail()).toBeNull();
    // The same model through someone's own key is billed elsewhere.
    await preview('Own v4');
    expect(detail()).toBeNull();
    expect(inline()).toBe(`Cindy v4 · ${line}`);
  });

  it('shows no price when the computer refuses, and asks again after it reconnects', async () => {
    read.mockRejectedValueOnce(new Error('[CHANNEL_NOT_ALLOWED]'));
    await render();
    await toggle();
    expect(detail()).toBeNull();

    const online = scope.runners;
    await render({ runners: online.map((runner) => ({ ...runner, online: false })) });
    expect(read).toHaveBeenCalledTimes(1);
    await render({ runners: online });
    expect(read).toHaveBeenCalledTimes(2);
    expect(detail()).toContain('$0.0125');
  });

  it('takes a known price back when the computer goes offline or no longer names it', async () => {
    await render();
    await toggle();
    expect(detail()).toContain('$0.0125');
    const online = scope.runners;
    await render({ runners: online.map((runner) => ({ ...runner, online: false })) });
    expect(detail()).toBeNull();
    read.mockRejectedValueOnce(new Error('[CHANNEL_NOT_ALLOWED]'));
    await render({ runners: online });
    expect(detail()).toBeNull();
  });

  it('keeps the answer for the chosen model when another one is previewed meanwhile', async () => {
    let answer!: (prices: Record<string, ModelPrice>) => void;
    read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await render();
    await toggle();
    await preview('Own v4');
    await act(async () => answer({ v4: { input: 1, output: 2 } }));
    expect(detail()).toBeNull();
    expect(inline()).toBe('Cindy v4 · Input $1 · Output $2 / million tokens');
  });

  it('never shows the price of another computer or account', async () => {
    let answerStudio!: (prices: Record<string, ModelPrice>) => void;
    read.mockImplementation((deviceId) =>
      deviceId === 'studio' && scope.accountScope === 'user-a'
        ? new Promise((resolve) => (answerStudio = resolve))
        : Promise.resolve({}),
    );
    await render();
    await toggle();
    await render({}, 'laptop');
    await act(async () => answerStudio({ v4: { input: 1, output: 2 } }));
    expect(detail()).toBeNull();

    read.mockResolvedValue({ v4: { input: 1, output: 2 } });
    await render({}, 'studio');
    expect(detail()).toBe('Input $1 · Output $2 / million tokens');
    read.mockResolvedValue({});
    await render({ accountScope: 'user-b' });
    expect(detail()).toBeNull();
  });
});
