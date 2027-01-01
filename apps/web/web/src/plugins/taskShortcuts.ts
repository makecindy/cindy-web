import { useCallback, useEffect, useRef, useState } from 'react';
import {
  REMOTE_RESOURCE_GET_CHANNEL,
  REMOTE_RESOURCE_PROTOCOL_VERSION,
  type RemoteResourceBlock,
  type RemoteResourceRef,
} from '@cindy/device-link';
import {
  isTaskShortcutUnavailableError,
  normalizeGhostCardTaskShortcut,
  type GhostCardTaskShortcut,
} from '@cindy/maker-shared/ghost-card-action';
import { api } from '../api';
import { useI18n } from '../i18n';
import { isExplicitUnsupportedChannelError } from '../net/channelErrors';
import { readRemotePush } from '../net/remoteEvents';

const COLLECTION = 'plugin-results';
const RETRY_DELAYS_MS = [2_000, 4_000, 6_000];

/** An action on the card of a plugin that the plugin also offers for the whole task. */
export interface PluginTaskShortcut {
  key: string;
  callId: string;
  pluginId: string;
  revision: string;
  actionId: string;
  label: string;
  /** What the button says while the plugin works. */
  pendingLabel?: string;
  icon: GhostCardTaskShortcut['icon'];
}

export function parsePluginTaskShortcuts(blocks: readonly RemoteResourceBlock[] | undefined): PluginTaskShortcut[] {
  const found = new Map<string, PluginTaskShortcut>();
  for (const block of (blocks ?? []).slice(0, 16)) {
    const data = block?.data as { pluginId?: unknown; revision?: unknown; items?: unknown } | null | undefined;
    if (block?.primitive !== 'plugin-card-actions' || !block.id || !data) continue;
    const { pluginId, revision, items } = data;
    if (typeof pluginId !== 'string' || !pluginId || typeof revision !== 'string' || !revision) continue;
    if (!Array.isArray(items) || items.length !== 1) continue;
    const item = items[0];
    const shortcut = normalizeGhostCardTaskShortcut(item?.taskShortcut?.icon, item?.taskShortcut?.title);
    // Anything that needs more than a press belongs to the card itself.
    if (!shortcut || item.disabled !== false || item.prompt !== undefined || item.url !== undefined) continue;
    if (item.submit || item.toggle || item.clearAction || item.modelSelect || item.copy !== undefined) continue;
    if (typeof item.id !== 'string' || !item.id || typeof item.label !== 'string') continue;
    const name = item.label.trim().slice(0, 80);
    if (!name) continue;
    const key = JSON.stringify([pluginId, block.id]);
    found.set(key, {
      key,
      callId: block.id,
      pluginId,
      revision,
      actionId: item.id,
      label: shortcut.title && shortcut.title !== name ? `${name} · ${shortcut.title}` : name,
      ...(typeof item.pendingLabel === 'string' ? { pendingLabel: item.pendingLabel } : {}),
      icon: shortcut.icon,
    });
  }
  return [...found.values()];
}

function concernsTask(refs: readonly RemoteResourceRef[] | undefined, sessionId: string): boolean {
  if (!refs?.length) return true;
  return refs.some((ref) => {
    if (ref.kind !== 'card') return false;
    if (ref.id === sessionId) return true;
    try {
      const ids: unknown = JSON.parse(ref.id);
      return Array.isArray(ids) && ids[0] === sessionId;
    } catch {
      return false;
    }
  });
}

export function usePluginTaskShortcuts({
  accountScope,
  deviceId,
  sessionId,
  online,
  visible,
}: {
  accountScope: string;
  deviceId: string;
  sessionId: string;
  online: boolean;
  /** Reads only while the task can be seen. */
  visible: boolean;
}): { shortcuts: PluginTaskShortcut[]; refresh: () => void } {
  const { locale } = useI18n();
  const binding = JSON.stringify([accountScope, deviceId, sessionId]);
  const [snapshot, setSnapshot] = useState<{ binding: string; shortcuts: PluginTaskShortcut[] }>();
  const refreshRef = useRef<() => void>(() => undefined);

  /** The computer does not know shortcuts. It is asked again when it reconnects, maybe as a newer version. */
  const unsupportedRef = useRef(false);
  useEffect(() => {
    unsupportedRef.current = false;
  }, [deviceId, online]);

  useEffect(() => {
    if (!online || !visible) return;
    let disposed = false;
    let reading = false;
    let dirty = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let due = Infinity;

    const schedule = (delay: number) => {
      if (disposed || unsupportedRef.current) return;
      if (reading) {
        dirty = true;
        return;
      }
      // Frequent changes must not put the next read off again and again.
      if (Date.now() + delay >= due) return;
      clearTimeout(timer);
      due = Date.now() + delay;
      timer = setTimeout(() => void read(), delay);
    };
    const read = async () => {
      due = Infinity;
      if (disposed || unsupportedRef.current) return;
      reading = true;
      let retry: number | undefined;
      try {
        const resource = await api.remoteResourceGet(deviceId, {
          client: { protocolVersion: REMOTE_RESOURCE_PROTOCOL_VERSION, primitives: ['plugin-card-actions'], locale },
          ref: { collectionId: COLLECTION, kind: 'card', id: sessionId },
          query: 'task-shortcuts',
        });
        if (disposed) return;
        failures = 0;
        setSnapshot({ binding, shortcuts: parsePluginTaskShortcuts(resource?.blocks) });
      } catch (error) {
        if (disposed) return;
        if (
          isTaskShortcutUnavailableError(error, REMOTE_RESOURCE_GET_CHANNEL) ||
          isExplicitUnsupportedChannelError(error)
        ) {
          unsupportedRef.current = true;
          setSnapshot(undefined);
        } else {
          retry = RETRY_DELAYS_MS[failures];
          failures += 1;
        }
      } finally {
        reading = false;
        if (dirty) {
          dirty = false;
          schedule(200);
        } else if (retry !== undefined) {
          schedule(retry);
        }
      }
    };

    refreshRef.current = () => schedule(200);
    const off = api.subscribeEvents((event) => {
      if (event.type !== 'remote-push') return;
      const push = readRemotePush(event.data);
      if (push?.kind !== 'remote-resources-changed' || push.deviceId !== deviceId) return;
      if (push.collectionId !== COLLECTION || !concernsTask(push.resourceRefs, sessionId)) return;
      failures = 0;
      schedule(200);
    });
    void read();
    return () => {
      disposed = true;
      refreshRef.current = () => undefined;
      clearTimeout(timer);
      off();
    };
  }, [binding, deviceId, locale, online, sessionId, visible]);

  return {
    shortcuts: online && snapshot?.binding === binding ? snapshot.shortcuts : [],
    refresh: useCallback(() => refreshRef.current(), []),
  };
}
