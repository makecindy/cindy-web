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

/** The computer marks linked projects in the title; the name of a project can start like that too. */
const LINKED_PREFIX = '✓ ';

export interface BuddyProject {
  id: string;
  name: string;
  linked: boolean;
}

const projectsRef = (botId: string) => `settings:${botId}/projects`;

async function readProjectForm(
  deviceId: string,
  botId: string,
  projectId: string,
  locale: string,
  transport: BuddySettingsTransport,
) {
  const page = await transport.remoteResourceGet(deviceId, {
    ref: botRef(`${projectsRef(botId)}/${projectId}`),
    client: fullClient(locale),
  });
  return findActionForBlock(page, 'project');
}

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
  const projects = await Promise.all(
    entries.map(async (raw): Promise<BuddyProject | null> => {
      const entry = asRecord(raw);
      const id = readString(entry.id);
      if (!id) return null;
      const title = resolveRemoteText(entry.title as RemoteText, locale) || id;
      if (!title.startsWith(LINKED_PREFIX)) return { id, name: title, linked: false };
      const name = title.slice(LINKED_PREFIX.length);
      // Only the project's own page tells the mark and the name apart.
      const sure = name.startsWith(LINKED_PREFIX);
      const form = sure ? null : await readProjectForm(deviceId, botId, id, locale, transport);
      return form?.values.linked === false ? { id, name: title, linked: false } : { id, name, linked: true };
    }),
  );
  return projects.filter((project) => project !== null);
}

export async function setBuddyProjectLinked(
  deviceId: string,
  botId: string,
  projectId: string,
  linked: boolean,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<void> {
  const form = await readProjectForm(deviceId, botId, projectId, locale, transport);
  if (!form) throw new BuddySettingsError('NOT_FOUND', 'Project unavailable');
  if (form.values.linked === linked) return;
  if (form.action.disabled) {
    throw new BuddySettingsError('PRECONDITION_FAILED', 'Buddy is not active');
  }
  await transport.remoteResourceInvoke(deviceId, {
    client: fullClient(locale),
    collectionId: TEAMMATES_COLLECTION_ID,
    actionId: form.action.id,
    resourceRef: botRef(`${projectsRef(botId)}/${projectId}`),
    input: { linked },
  });
}
