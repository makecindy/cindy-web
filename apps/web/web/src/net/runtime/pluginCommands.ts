import { isSharedTaskPeer } from '@cindy/device-link';
import {
  expandGhostCommand,
  parseGhostCommandToken,
  splitGhostDirective,
} from '@cindy/maker-shared/ghost-command';
import { parseComposerPlugins, splitPluginCommand, type ComposerPlugin } from '../../pluginCommands';
import { extractErrorCode, isDeviceMissingChannelError } from '../channelErrors';
import type { BrowserRuntimeContext } from './context';
import { createRuntimeError } from './helpers';

const CHANNEL = 'ghosts:composer-list';

const refusesOptions = (error: unknown): boolean =>
  extractErrorCode(error) === 'INVALID_PARAMS' ||
  /\[INVALID_PARAMS\]/.test(error instanceof Error ? error.message : String(error));

async function readPlugins(
  runtime: BrowserRuntimeContext,
  executorId: string,
  workingDir: string,
): Promise<ComposerPlugin[]> {
  const read = (args: unknown[]) => runtime.controller.invoke<unknown>(executorId, CHANNEL, args);
  try {
    return parseComposerPlugins(await read([workingDir, { iconRefs: 1, omitIcons: true }]));
  } catch (error) {
    if (isDeviceMissingChannelError(error)) return [];
    if (!refusesOptions(error)) throw error;
    return parseComposerPlugins(await read(workingDir ? [workingDir] : []));
  }
}

export async function expandPluginCommand(
  runtime: BrowserRuntimeContext,
  executorId: string,
  text: string,
  workingDir: unknown,
  assertNotStopped: () => void,
): Promise<string> {
  if (
    !parseGhostCommandToken(text) ||
    splitGhostDirective(text) ||
    splitPluginCommand(text) ||
    isSharedTaskPeer(executorId)
  ) {
    return text;
  }
  const scopeGeneration = runtime.scopeGeneration;
  let plugins: ComposerPlugin[];
  try {
    plugins = await readPlugins(runtime, executorId, typeof workingDir === 'string' ? workingDir : '');
  } catch (error) {
    // Stop wins over a lost connection, which would send the message again later.
    assertNotStopped();
    // Nothing was sent yet, so a timeout here must not look like an unconfirmed delivery.
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      uncertainDelivery: false,
    });
  }
  if (runtime.scopeGeneration !== scopeGeneration) {
    throw createRuntimeError('Account changed while sending', {
      code: 'ACCOUNT_SCOPE_CHANGED',
      uncertainDelivery: false,
    });
  }
  assertNotStopped();
  return expandGhostCommand(text, plugins);
}
