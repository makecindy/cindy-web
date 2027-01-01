import { api } from '../api';
import type { I18nContextValue } from '../i18n';
import type { BuddyPinHost, BuddyProfile, RunnerDevice } from '../types';
import { botRef, minimalClient } from './buddySettings';
import { readHostErrorCode } from './channelErrors';

/**
 * The computers to ask when the pin changes. The built-in Cindy is one entry over several computers and
 * shows as pinned while any of them pins it, so unpinning has to reach each one.
 */
export function buddyPinTargets(
  buddy: Pick<BuddyProfile, 'executorId' | 'pinnedAt' | 'pinHosts'>,
): BuddyPinHost[] {
  const hosts = buddy.pinHosts ?? [];
  if (buddy.pinnedAt) return hosts.filter((host) => host.pinned);
  return hosts.filter((host) => host.executorId === buddy.executorId).slice(0, 1);
}

function failureText(error: unknown, device: string, t: I18nContextValue['t']): string {
  const code = readHostErrorCode(error);
  if (code === 'NOT_FOUND') return t('buddy.settings.err.notFound');
  if (code === 'UNSUPPORTED_CAPABILITY') return t('buddy.settings.err.unsupported', { device });
  return t('buddy.pinFailed');
}

export async function toggleBuddyPin(
  buddy: BuddyProfile,
  deps: {
    runners: readonly Pick<RunnerDevice, 'deviceId' | 'name' | 'online' | 'remoteControlEnabled'>[];
    accountScope: () => string;
    locale: string;
    t: I18nContextValue['t'];
    showToast: (message: string, kind?: 'info' | 'error') => void;
    refresh: (deviceIds: string[]) => Promise<unknown>;
  },
  transport: Pick<typeof api, 'remoteResourceInvoke'> = api,
): Promise<void> {
  const { t } = deps;
  const pinned = !buddy.pinnedAt;
  const targets = buddyPinTargets(buddy).map(({ executorId, botId }) => {
    const runner = deps.runners.find((entry) => entry.deviceId === executorId);
    const online = Boolean(runner?.online && runner.remoteControlEnabled);
    return { executorId, botId, name: runner?.name ?? buddy.executorName, online };
  });
  const offline = targets.find((target) => !target.online);
  if (offline) {
    deps.showToast(t('automations.action.offlineHint', { device: offline.name }), 'error');
    return;
  }
  const scope = deps.accountScope();
  const results = await Promise.allSettled(
    targets.map(async ({ executorId, botId }) => {
      const resourceRef = botRef(botId);
      const response = await transport.remoteResourceInvoke(executorId, {
        client: minimalClient(deps.locale),
        collectionId: resourceRef.collectionId,
        actionId: 'pin',
        resourceRef,
        input: { pinned },
      });
      if (!response) throw new Error('No answer to the pin request');
    }),
  );
  if (deps.accountScope() !== scope) return;
  const failedIndex = results.findIndex((result) => result.status === 'rejected');
  const failed = results[failedIndex];
  if (failed?.status === 'rejected') {
    deps.showToast(failureText(failed.reason, targets[failedIndex]!.name, t), 'error');
  } else {
    deps.showToast(t(pinned ? 'buddy.pinned' : 'buddy.unpinned'));
  }
  await deps.refresh(targets.map((target) => target.executorId));
}
