import type { PluginTaskPreferences, RemoteActionInvokeRequest, RemoteActionInvokeResponse } from '@cindy/device-link';

const refuse = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });

/** What each computer keeps for the tasks that its plugins create. */
export function createDemoPluginTaskSettings() {
  const configs = new Map<string, { revision: number; config: PluginTaskPreferences['config'] }>();
  return {
    invoke(deviceId: string, request: RemoteActionInvokeRequest): RemoteActionInvokeResponse | null {
      if (request.actionId !== 'task-settings:get' && request.actionId !== 'task-settings:set') return null;
      const key = `${deviceId} ${request.resourceRef?.id}`;
      let kept = configs.get(key) ?? { revision: 1, config: {} };
      if (request.actionId === 'task-settings:set') {
        const { expectedRevision, model, permissionMode } = (request.input ?? {}) as {
          expectedRevision?: string;
          model?: PluginTaskPreferences['config'] | null;
          permissionMode?: string | null;
        };
        if (expectedRevision !== String(kept.revision)) throw refuse('PLUGIN_SETTINGS_CHANGED');
        const { permissionMode: keptMode, ...keptModel } = kept.config;
        const mode = permissionMode === undefined ? keptMode : permissionMode;
        kept = {
          revision: kept.revision + 1,
          config: { ...(model === undefined ? keptModel : model), ...(mode ? { permissionMode: mode } : {}) },
        };
        configs.set(key, kept);
      }
      const result: PluginTaskPreferences = {
        revision: String(kept.revision),
        config: kept.config,
        permissionModes: ['ask', 'auto', 'bypassPermissions'],
        defaultPermissionMode: 'ask',
        remoteRoutes: true,
      };
      return { effects: [], result };
    },
  };
}
