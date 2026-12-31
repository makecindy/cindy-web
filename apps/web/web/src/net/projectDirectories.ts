import {
  PROJECT_ALIASES_GET_CHANNEL,
  PROJECT_SETTINGS_SET_CHANNEL,
  parseHostProjectAliasesSnapshot,
  type ProjectDirectory,
} from '@cindy/maker-shared/project-alias-sync';
import {
  PROJECT_DEVICE_OUTDATED,
  directoryKey,
  readProjectDirectories,
  storesProjectDirectories,
  type ProjectDirectoryEdit,
} from '../projects';
import type { EndpointHost } from './endpoints';
import { PROJECT_DIRECTORY_RPC_TIMEOUT_MS } from './runtime/constants';

/** By device: the same project can be spelled in more than one way. */
const runningEdits = new Map<string, Promise<unknown>>();

/**
 * Gives one directory to a project's tasks, changes what they may do there, or takes it away, and
 * resolves to the directories the device then keeps. The device only takes whole lists and has no
 * revision to check them against, so edits run one after another and each starts from the list the
 * device has at that moment. Every other directory goes back exactly as it was read.
 */
export function editProjectDirectory(
  host: EndpointHost,
  deviceId: string,
  dir: string,
  edit: ProjectDirectoryEdit,
): Promise<ProjectDirectory[]> {
  const projectKey = `local:${dir}`;
  const scopeGeneration = host.scopeGeneration;
  // By then the page has said it failed; access must not still be granted after that.
  const deadline = edit.askedAt + PROJECT_DIRECTORY_RPC_TIMEOUT_MS;
  const assertWanted = () => {
    if (host.scopeGeneration !== scopeGeneration) throw new Error('The account changed');
    if (Date.now() >= deadline) throw new Error('Timed out before the device was asked');
  };
  const invoke = (channel: string, args: unknown[]) => {
    assertWanted();
    return host.controller.invoke(deviceId, channel, args, {
      noResultCache: true,
      // The request can wait twice: for the link to open, and in the link's own send queue.
      beforeDispatch: assertWanted,
      preSend: assertWanted,
    });
  };
  const parse = (raw: unknown) => {
    const settings = parseHostProjectAliasesSnapshot(raw);
    if (!settings?.ownerStamp || !storesProjectDirectories(settings)) {
      throw new Error(PROJECT_DEVICE_OUTDATED);
    }
    const directories = readProjectDirectories(raw, settings.platform, projectKey);
    // Saving over a list that was not understood would lose or change access nobody saw.
    if (!directories) throw new Error('The directories stored for this project cannot be read');
    return { directories, platform: settings.platform, ownerStamp: settings.ownerStamp };
  };
  const run = async (): Promise<ProjectDirectory[]> => {
    const { directories, platform, ownerStamp } = parse(await invoke(PROJECT_ALIASES_GET_CHANNEL, []));
    const key = directoryKey(edit.path, platform);
    const at = directories.findIndex((entry) => directoryKey(entry.path, platform) === key);
    if (edit.access === null ? at < 0 : directories[at]?.access === edit.access) return directories;
    const next = [...directories];
    if (edit.access === null) next.splice(at, 1);
    else if (at < 0) next.push({ path: edit.path, access: edit.access });
    else next[at] = { ...next[at]!, access: edit.access };
    const reply = await invoke(PROJECT_SETTINGS_SET_CHANNEL, [
      { projectKey, field: 'profile', value: { directories: next }, create: false, ...ownerStamp },
    ]);
    return parse(reply).directories;
  };
  const edited = (runningEdits.get(deviceId) ?? Promise.resolve()).then(run, run);
  runningEdits.set(deviceId, edited);
  const forget = () => {
    if (runningEdits.get(deviceId) === edited) runningEdits.delete(deviceId);
  };
  edited.then(forget, forget);
  return edited;
}
