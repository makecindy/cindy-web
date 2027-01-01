import type { PluginTaskPreferences } from '@cindy/device-link';
import { invokePluginAction, type PluginApiPort } from './pluginClient';

type TaskModel = Omit<PluginTaskPreferences['config'], 'permissionMode'>;
export type PluginTaskPatch = { model: TaskModel | null } | { permissionMode: string | null };

const CONFIG_TEXTS = [
  'agentKind',
  'model',
  'providerId',
  'agentDeviceId',
  'effort',
  'modelGroup',
  'permissionMode',
] as const;

function parsePreferences(raw: unknown): PluginTaskPreferences {
  const value = raw as Partial<PluginTaskPreferences> | null | undefined;
  if (
    !value ||
    typeof value.revision !== 'string' ||
    !value.config ||
    typeof value.config !== 'object' ||
    Array.isArray(value.config) ||
    CONFIG_TEXTS.some((key) => value.config![key] != null && typeof value.config![key] !== 'string') ||
    typeof value.defaultPermissionMode !== 'string' ||
    !Array.isArray(value.permissionModes) ||
    !value.permissionModes.every((mode) => typeof mode === 'string')
  ) {
    throw new Error('Unreadable plugin task settings');
  }
  return value as PluginTaskPreferences;
}

type Options = { locale: string; port?: Pick<PluginApiPort, 'remoteResourceInvoke'> };

export async function loadPluginTaskPreferences(
  deviceId: string,
  pluginId: string,
  opts: Options,
): Promise<PluginTaskPreferences> {
  return parsePreferences(await invokePluginAction(deviceId, pluginId, 'task-settings:get', {}, opts));
}

export async function savePluginTaskPreferences(
  deviceId: string,
  pluginId: string,
  /** The computer refuses when the settings are no longer the ones that were shown. */
  expectedRevision: string,
  patch: PluginTaskPatch,
  opts: Options,
): Promise<PluginTaskPreferences> {
  return parsePreferences(
    await invokePluginAction(deviceId, pluginId, 'task-settings:set', { expectedRevision, ...patch }, opts),
  );
}

export function isPluginTaskPatchApplied({ config }: PluginTaskPreferences, patch: PluginTaskPatch): boolean {
  if ('permissionMode' in patch) return (config.permissionMode || null) === patch.permissionMode;
  const { model } = patch;
  if (!model) return !config.model;
  return (['agentKind', 'providerId', 'model', 'agentDeviceId', 'effort', 'modelGroup', 'fastMode'] as const).every(
    (key) => (config[key] || null) === (model[key] || null),
  );
}
