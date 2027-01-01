import { resolveRemoteText, type RemoteText } from '@cindy/device-link';
import {
  asRecord,
  botRef,
  BuddySettingsError,
  defaultTransport,
  findActionForBlock,
  fullClient,
  readString,
  TEAMMATES_COLLECTION_ID,
  type BuddySettingsTransport,
} from './buddySettings';

export interface BuddyAutomation {
  id: string;
  name: string;
  /** How often it runs and when, already worded by the computer. */
  detail: string;
  active: boolean;
}

export interface BuddyAutomationChange {
  /** The computer's question when turning it off stops runs that are under way. */
  confirmation: { title: string; body: string; confirmLabel: string } | null;
  run: () => Promise<void>;
}

const automationsRef = (botId: string) => `settings:${botId}/automations`;

export async function listBuddyAutomations(
  deviceId: string,
  botId: string,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<BuddyAutomation[]> {
  const resource = await transport.remoteResourceGet(deviceId, {
    ref: botRef(automationsRef(botId)),
    client: fullClient(locale),
  });
  const block = resource?.blocks?.find((item) => item.id === 'automations');
  // Without automations the page is only a sentence.
  if (block?.primitive === 'markdown') return [];
  const { entries, values } = asRecord(block?.data);
  if (!Array.isArray(entries)) throw new BuddySettingsError('INTERNAL', 'Invalid automation list');
  const active = asRecord(values);
  return entries.flatMap((raw) => {
    const entry = asRecord(raw);
    const id = readString(entry.id);
    if (!id || typeof active[id] !== 'boolean') return [];
    return [
      {
        id,
        name: resolveRemoteText(entry.title as RemoteText, locale) || id,
        detail: resolveRemoteText(entry.subtitle as RemoteText, locale),
        active: active[id],
      },
    ];
  });
}

/**
 * Reads the automation's own page, so the question is about this one and its present runs.
 * Null when it is already as wanted.
 */
export async function prepareBuddyAutomation(
  deviceId: string,
  botId: string,
  automationId: string,
  active: boolean,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<BuddyAutomationChange | null> {
  const ref = botRef(`${automationsRef(botId)}/${automationId}`);
  const client = fullClient(locale);
  const page = await transport.remoteResourceGet(deviceId, { ref, client });
  const form = findActionForBlock(page, 'automation');
  if (!form) throw new BuddySettingsError('NOT_FOUND', 'Automation unavailable');
  if (form.values.active === active) return null;
  if (form.action.disabled) throw new BuddySettingsError('AUTOMATION_ENDED', 'Automation has ended');
  const { confirmation, id: actionId } = form.action;
  return {
    confirmation:
      !active && confirmation
        ? {
            title: resolveRemoteText(confirmation.title, locale),
            body: confirmation.body ? resolveRemoteText(confirmation.body, locale) : '',
            confirmLabel: confirmation.confirmLabel
              ? resolveRemoteText(confirmation.confirmLabel, locale)
              : '',
          }
        : null,
    run: async () => {
      await transport.remoteResourceInvoke(deviceId, {
        client,
        collectionId: TEAMMATES_COLLECTION_ID,
        actionId,
        resourceRef: ref,
        input: { active },
      });
    },
  };
}
