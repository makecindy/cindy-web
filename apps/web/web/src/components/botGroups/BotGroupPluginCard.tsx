import { useEffect, useState } from 'react';
import { ChevronRight, Puzzle } from 'lucide-react';
import {
  groupPluginCaption,
  groupPluginLink,
  organizationPluginDenied,
  type BotGroupMessageView,
  type BotGroupPluginCard as PluginCardData,
} from '@cindy/maker-shared/botGroupChat';
import { useI18n } from '../../i18n';
import { readHostErrorCode } from '../../net/channelErrors';
import { marketText, readMarketEntry } from '../../plugins/pluginMarket';
import { formatNaraUrl } from '../../router';
import { NaraLink } from '../NaraLink';

type SharedPlugin = PluginCardData['data'] & { name: string };

export function sharedPluginOf({
  content,
  pluginCard,
}: Pick<BotGroupMessageView, 'content' | 'pluginCard'>): { caption: string; plugin?: SharedPlugin } {
  if (pluginCard) {
    const { data, fallback } = pluginCard;
    const name = data.scope === 'public' ? marketText(fallback.replace(/^\[[^\]]*\]/, ''), 200) : '';
    return { caption: groupPluginCaption(content, pluginCard), plugin: { ...data, name } };
  }
  const link = groupPluginLink(content);
  return link?.organizationPluginId
    ? {
        caption: link.caption,
        plugin: { pluginId: link.organizationPluginId, scope: 'organization', name: '' },
      }
    : { caption: content };
}

export function BotGroupPluginCard({
  plugin,
  executorId,
  online,
}: {
  plugin: SharedPlugin;
  executorId: string | null;
  online: boolean;
}) {
  const { t, locale } = useI18n();
  const { pluginId, scope } = plugin;
  const [found, setFound] = useState<{ name: string; iconUrl: string | null } | 'denied' | null>(null);
  const isOrganization = scope === 'organization';

  useEffect(() => {
    setFound(null);
    if (!isOrganization || !executorId || !online) return undefined;
    let live = true;
    readMarketEntry(executorId, pluginId, { locale }).then(
      (entry) => {
        if (live) setFound(entry.origins[0] === 'organization' ? entry : 'denied');
      },
      (error: unknown) => {
        if (live && organizationPluginDenied({ code: readHostErrorCode(error) })) setFound('denied');
      },
    );
    return () => {
      live = false;
    };
  }, [executorId, isOrganization, locale, online, pluginId]);

  const entry = found === 'denied' ? null : found;
  const kind = t(isOrganization ? 'botGroup.plugin.organization' : 'settings.tab.plugins');
  const name = entry?.name || plugin.name;
  const body = (
    <>
      <span className="nara-bg-plugin-icon" aria-hidden="true">
        {entry?.iconUrl ? (
          <img
            src={entry.iconUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setFound({ ...entry, iconUrl: null })}
          />
        ) : (
          <Puzzle size={16} />
        )}
      </span>
      <span className="nara-bg-plugin-text">
        <strong>{found === 'denied' ? t('botGroup.plugin.noAccess') : name || kind}</strong>
        {name && found !== 'denied' && <span>{kind}</span>}
      </span>
    </>
  );
  return executorId && found !== 'denied' ? (
    <NaraLink
      className="nara-bg-plugin-card"
      href={formatNaraUrl(
        { kind: 'settings', section: 'plugins', runnerId: executorId, pluginId, market: true },
        window.location.search,
      )}
    >
      {body}
      <ChevronRight size={14} aria-hidden="true" />
    </NaraLink>
  ) : (
    <div className="nara-bg-plugin-card">{body}</div>
  );
}
