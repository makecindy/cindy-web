// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBotGroupPluginCard,
  organizationPluginReference,
} from '@cindy/maker-shared/botGroupChat';

import { I18nProvider } from '../../i18n';
import * as market from '../../plugins/pluginMarket';
import { BotGroupPluginCard, sharedPluginOf } from './BotGroupPluginCard';

const ID = `c${'a1'.repeat(12)}`;
const PAGE = '/settings/plugin-market/dev';

describe('a plugin shared in a group', () => {
  let container: HTMLDivElement;
  let root: Root;
  const read = vi.fn<typeof market.readMarketEntry>();
  const show = (content: string, { online = true, executorId = 'dev' as string | null } = {}) =>
    act(async () =>
      root.render(
        <I18nProvider initialLocale="en">
          <BotGroupPluginCard
            plugin={sharedPluginOf({ content }).plugin!}
            executorId={executorId}
            online={online}
          />
        </I18nProvider>,
      ),
    );
  const card = () => container.querySelector('.nara-bg-plugin-card')!;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    read.mockReset();
    vi.spyOn(market, 'readMarketEntry').mockImplementation(read);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('is told from the words around it', () => {
    const pluginCard = buildBotGroupPluginCard(ID, 'public', 'Weather\u202e');
    expect(sharedPluginOf({ content: `Try this\n${pluginCard.fallback}`, pluginCard })).toEqual({
      caption: 'Try this',
      plugin: { pluginId: ID, scope: 'public', name: 'Weather' },
    });
    expect(sharedPluginOf({ content: pluginCard.fallback, pluginCard }).caption).toBe('');
    const reference = organizationPluginReference(ID);
    expect(sharedPluginOf({ content: `For us\n${reference}` })).toEqual({
      caption: 'For us',
      plugin: { pluginId: ID, scope: 'organization', name: '' },
    });
    for (const content of [`Write ${reference} like this`, '[[cindy:org-plugin:nope]]', 'Hello']) {
      expect(sharedPluginOf({ content })).toEqual({ caption: content });
    }
  });

  it('names a plugin of the organization once its computer knows it', async () => {
    let answer!: (entry: market.MarketEntryDetail) => void;
    read.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await show(organizationPluginReference(ID));
    expect(card().textContent).toBe('Organization plugins');
    expect(card().getAttribute('href')).toBe(`${PAGE}/${ID}`);
    await act(async () =>
      answer({ name: 'Style Guide', iconUrl: null, origins: ['organization'] } as unknown as market.MarketEntryDetail),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith('dev', ID, { locale: 'en' });
    expect(card().textContent).toBe('Style GuideOrganization plugins');
  });

  it('leads nowhere without access, but does after a lost answer', async () => {
    read.mockRejectedValueOnce(new Error('[IPC_ERROR] [NOT_FOUND] Plugin not found'));
    await show(organizationPluginReference(ID));
    expect(card().tagName).toBe('DIV');
    expect(card().textContent).toBe('Organization plugin · No access');

    await show(organizationPluginReference(ID), { online: false });
    read.mockRejectedValueOnce(new Error('RPC timed out'));
    await show(organizationPluginReference(ID));
    expect(card().getAttribute('href')).toBe(`${PAGE}/${ID}`);
    await show(organizationPluginReference(ID), { executorId: null });
    expect(card().tagName).toBe('DIV');
  });
});
