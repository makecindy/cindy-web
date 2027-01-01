import { useCallback, useMemo, useState } from 'react';
import { usePluginTaskShortcuts, type PluginTaskShortcut } from '../../plugins/taskShortcuts';
import { useDocumentVisible } from '../../useDocumentVisible';
import { PluginCardActions } from './PluginCardActions';

interface Kept {
  shortcut: PluginTaskShortcut;
  /** It still has a link or a notice to show. */
  visible: boolean;
}

function Shortcut({
  shortcut,
  gone,
  onKeep,
  ...card
}: {
  shortcut: PluginTaskShortcut;
  /** The plugin offers it no longer, but what it started has not ended. */
  gone: boolean;
  onKeep: (key: string, kept: Kept | null) => void;
  deviceId: string;
  sessionId: string;
  accountScope: string;
  online: boolean;
  visible: boolean;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
  onRevalidate: () => void;
}) {
  const data = useMemo(
    () => ({
      pluginId: shortcut.pluginId,
      revision: shortcut.revision,
      items: [
        {
          id: shortcut.actionId,
          label: shortcut.label,
          pendingLabel: shortcut.pendingLabel,
          icon: shortcut.icon,
          disabled: gone,
        },
      ],
    }),
    [gone, shortcut],
  );
  const keep = useCallback(
    (state: { keepMounted: boolean; visible: boolean }) =>
      onKeep(shortcut.key, state.keepMounted ? { shortcut, visible: state.visible } : null),
    [onKeep, shortcut],
  );
  return (
    <div className={gone ? 'is-gone' : undefined}>
      <PluginCardActions {...card} callId={shortcut.callId} data={data} onInteractionStateChange={keep} />
    </div>
  );
}

/** The actions that the plugins of a task offer for the whole task, such as opening its preview. */
export function TaskPluginShortcuts(props: {
  deviceId: string;
  sessionId: string;
  accountScope: string;
  online: boolean;
  visible: boolean;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}) {
  const { deviceId, sessionId, accountScope, online } = props;
  const documentVisible = useDocumentVisible();
  const visible = props.visible && documentVisible;
  const { shortcuts, refresh } = usePluginTaskShortcuts({ accountScope, deviceId, sessionId, online, visible });
  const [kept, setKept] = useState<Readonly<Record<string, Kept>>>({});
  const keep = useCallback(
    (key: string, next: Kept | null) =>
      setKept((current) => {
        if (next) return { ...current, [key]: next };
        if (!current[key]) return current;
        const { [key]: _ended, ...rest } = current;
        return rest;
      }),
    [],
  );
  const offered = new Set(shortcuts.map(({ key }) => key));
  const gone = Object.values(kept).filter(({ shortcut }) => !offered.has(shortcut.key));
  if (shortcuts.length + gone.length === 0) return null;
  const empty = shortcuts.length === 0 && !gone.some((entry) => entry.visible);

  return (
    <div className={`nara-task-shortcuts${empty ? ' is-empty' : ''}`} data-testid="nara-task-shortcuts">
      {[...shortcuts, ...gone.map(({ shortcut }) => shortcut)].map((shortcut) => (
        <Shortcut
          key={shortcut.key}
          {...props}
          shortcut={shortcut}
          gone={!offered.has(shortcut.key)}
          onKeep={keep}
          onRevalidate={refresh}
        />
      ))}
    </div>
  );
}
