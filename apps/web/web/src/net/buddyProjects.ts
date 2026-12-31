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

/** The computer marks linked projects in the title; only a project's own page states it as a value. */
const LINKED_PREFIX = '✓ ';

export interface BuddyProject {
  id: string;
  name: string;
  linked: boolean;
}

const projectsRef = (botId: string) => `settings:${botId}/projects`;

export async function listBuddyProjects(
  deviceId: string,
  botId: string,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<BuddyProject[]> {
  const resource = await transport.remoteResourceGet(deviceId, {
    ref: botRef(projectsRef(botId)),
    client: fullClient(locale),
  });
  const block = resource?.blocks?.find((item) => item.id === 'projects');
  const entries = asRecord(block?.data).entries;
  if (!Array.isArray(entries)) throw new BuddySettingsError('INTERNAL', 'Invalid project list');
  return entries.flatMap((raw) => {
    const entry = asRecord(raw);
    const id = readString(entry.id);
    if (!id) return [];
    const title = resolveRemoteText(entry.title as RemoteText, locale) || id;
    const linked = title.startsWith(LINKED_PREFIX);
    return [{ id, name: linked ? title.slice(LINKED_PREFIX.length) : title, linked }];
  });
}

export async function setBuddyProjectLinked(
  deviceId: string,
  botId: string,
  projectId: string,
  linked: boolean,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<void> {
  const ref = botRef(`${projectsRef(botId)}/${projectId}`);
  const client = fullClient(locale);
  const page = await transport.remoteResourceGet(deviceId, { ref, client });
  const form = findActionForBlock(page, 'project');
  if (!form) throw new BuddySettingsError('NOT_FOUND', 'Project unavailable');
  if (form.values.linked === linked) return;
  if (form.action.disabled) {
    throw new BuddySettingsError('PRECONDITION_FAILED', 'Buddy is not active');
  }
  await transport.remoteResourceInvoke(deviceId, {
    client,
    collectionId: TEAMMATES_COLLECTION_ID,
    actionId: form.action.id,
    resourceRef: ref,
    input: { linked },
  });
}
