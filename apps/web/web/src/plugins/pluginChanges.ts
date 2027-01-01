import { PLUGIN_COLLECTION, REMOTE_RESOURCE_CHANGED_CHANNEL } from '@cindy/device-link';
import { api } from '../api';

/** Tells when the plugins of these computers should be read again: on return to the page, or when one says so. */
export function watchPluginChanges(
  deviceIds: readonly string[],
  onChange: (deviceId: string) => void,
): () => void {
  const onFocusOrVisible = () => {
    if (document.visibilityState === 'visible') deviceIds.forEach(onChange);
  };
  window.addEventListener('focus', onFocusOrVisible);
  document.addEventListener('visibilitychange', onFocusOrVisible);
  const unsubscribe = api.subscribeEvents((event) => {
    if (event.type !== 'remote-push') return;
    const data = event.data as { deviceId?: unknown; channel?: unknown; payload?: unknown } | null;
    if (data?.channel !== REMOTE_RESOURCE_CHANGED_CHANNEL) return;
    const payload = data.payload as { collectionId?: unknown } | null;
    if (payload?.collectionId !== PLUGIN_COLLECTION) return;
    if (typeof data.deviceId === 'string' && deviceIds.includes(data.deviceId)) onChange(data.deviceId);
  });
  return () => {
    window.removeEventListener('focus', onFocusOrVisible);
    document.removeEventListener('visibilitychange', onFocusOrVisible);
    unsubscribe();
  };
}
