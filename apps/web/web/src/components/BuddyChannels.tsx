import { useCallback, useMemo } from 'react';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/en';
import {
  listBuddyChannels,
  type BuddyChannel,
  type BuddyChannelTask,
  type BuddyChannelTaskKind,
} from '../net/buddyChannels';
import { parseBuddySettingsError } from '../net/buddySettings';
import { formatNaraUrl } from '../router';
import { makeThreadKey } from '../threadKey';
import type { UnifiedThread } from '../types';
import { BuddyListNotice, useBuddyList } from './buddyList';
import { formatRelativeMessageTime } from './MessageActionBar';
import { NaraLink } from './NaraLink';

export interface BuddyChannelsProps {
  executorId: string;
  botId: string;
  threads: readonly UnifiedThread[];
  online: boolean;
  describeError: (code: string, message: string) => string;
}

const KIND_KEYS: Record<BuddyChannelTaskKind, MessageKey> = {
  'owner-dm': 'buddy.settings.channels.ownerDm',
  group: 'buddy.settings.channels.group',
  topic: 'buddy.settings.channels.topic',
  'guest-dm': 'buddy.settings.channels.guestDm',
};

const PLATFORM_KEYS: Partial<Record<string, MessageKey>> = {
  feishu: 'buddy.settings.channels.feishu',
  wecom: 'buddy.settings.channels.wecom',
  dingtalk: 'buddy.settings.channels.dingtalk',
  wechat: 'login.provider.wechat',
};

const PLATFORM_NAMES: Partial<Record<string, string>> = {
  telegram: 'Telegram',
  lark: 'Lark',
  discord: 'Discord',
  imessage: 'iMessage',
  slack: 'Slack',
};

/** What the shared list code calls a conversation from a platform the computer does not name. */
const UNKNOWN_PLATFORM = 'im';

const ignoreWork = () => {};

/**
 * Platforms with conversations but no connection of the buddy's own, such as a shared WeChat.
 * On the others the computer decides what is listed: conversations put away there stay away.
 */
function channelsFromThreads(
  threads: readonly UnifiedThread[],
  executorId: string,
  botId: string,
  connected: readonly BuddyChannel[],
): BuddyChannel[] {
  const known = new Set(connected.map(({ platform }) => (platform === 'lark' ? 'feishu' : platform)));
  const listed = new Set(connected.flatMap(({ tasks }) => tasks?.map((task) => task.sessionId) ?? []));
  const groups = new Map<string, Array<BuddyChannelTask & { lastActivityAt: number }>>();
  for (const thread of threads) {
    if (
      thread.executorId !== executorId ||
      thread.companionId !== botId ||
      thread.companionRole !== 'channel' ||
      thread.status !== 'active'
    ) {
      continue;
    }
    const platform = thread.companionChannel ?? UNKNOWN_PLATFORM;
    if (known.has(platform) || listed.has(thread.sessionId)) continue;
    const task = {
      sessionId: thread.sessionId,
      kind: null,
      name: thread.title,
      lastActivityAt: thread.updatedAt,
    };
    groups.set(platform, [...(groups.get(platform) ?? []), task]);
  }
  return [...groups].map(([platform, tasks]) => ({
    id: `threads:${platform}`,
    platform,
    account: '',
    tasks: tasks.sort((a, b) => b.lastActivityAt - a.lastActivityAt),
  }));
}

/** A buddy's conversations on chat platforms. Mount with a key per buddy and computer. */
export function BuddyChannels({
  executorId,
  botId,
  threads,
  online,
  describeError,
}: BuddyChannelsProps) {
  const { t, tp, locale } = useI18n();
  const read = useCallback(
    () => listBuddyChannels(executorId, botId, locale),
    [executorId, botId, locale],
  );
  const describe = (cause: unknown) => {
    const parsed = parseBuddySettingsError(cause);
    return describeError(parsed.code, parsed.message);
  };
  const { items, loading, loadError, load } = useBuddyList<BuddyChannel>(
    online,
    read,
    describe,
    ignoreWork,
  );
  const channels = useMemo(
    () => items && [...items, ...channelsFromThreads(threads, executorId, botId, items)],
    [items, threads, executorId, botId],
  );
  const partial = items?.some((channel) => channel.tasks === null);
  const problem = loadError ?? (partial ? t('buddy.settings.err.generic') : null);

  const platformName = (platform: string) => {
    const key = PLATFORM_KEYS[platform];
    if (key) return t(key);
    return platform === UNKNOWN_PLATFORM
      ? t('buddy.settings.tab.channels')
      : (PLATFORM_NAMES[platform] ?? platform);
  };

  return (
    <>
      <BuddyListNotice
        message={problem}
        onRetry={() => void load()}
        retryDisabled={!online || loading}
      />
      {!channels ? (
        loading && (
          <div className="nara-settings-card">
            <div className="nara-buddy-memory-empty" role="status">
              <span className="nara-working-light" aria-hidden="true" />
            </div>
          </div>
        )
      ) : channels.length === 0 ? (
        <div className="nara-settings-card">
          <div className="nara-buddy-memory-empty">{t('buddy.settings.channels.empty')}</div>
        </div>
      ) : (
        channels.map((channel) => (
          <div key={channel.id} className="nara-settings-card">
            <div className="nara-settings-card-head">
              {platformName(channel.platform)}
              {channel.account && (
                <span className="nara-buddy-channel-account"> · {channel.account}</span>
              )}
            </div>
            {channel.tasks?.length === 0 && (
              <div className="nara-buddy-memory-empty">{t('buddy.settings.channels.noTasks')}</div>
            )}
            {channel.tasks?.map((task) => {
              const kind = task.kind && t(KIND_KEYS[task.kind]);
              const title = task.kind === 'owner-dm' ? kind : task.name || kind;
              const detail = [
                title === kind ? null : kind,
                task.lastActivityAt && formatRelativeMessageTime(task.lastActivityAt, t, tp),
              ];
              return (
                <NaraLink
                  key={task.sessionId}
                  className="nara-buddy-memory-row"
                  href={formatNaraUrl(
                    {
                      kind: 'threads',
                      statusMode: 'active',
                      threadId: makeThreadKey(executorId, task.sessionId),
                    },
                    window.location.search,
                  )}
                >
                  <span className="nara-buddy-memory-row-title">{title || task.sessionId}</span>
                  <span className="nara-buddy-memory-row-sub">
                    {detail.filter(Boolean).join(' · ')}
                  </span>
                </NaraLink>
              );
            })}
          </div>
        ))
      )}
    </>
  );
}
