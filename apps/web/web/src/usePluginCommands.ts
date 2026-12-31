import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';
import { api } from './api';
import { NO_AT_TRIGGER, type AtTriggerState } from './atMentionEditor';
import type { MarkdownComposerHandle } from './components/MarkdownComposer';
import { filterComposerPlugins, type ComposerPlugin } from './pluginCommands';
import { useClosedTrigger, useSuggestionList, type SuggestionList } from './useSuggestionList';

const NO_PLUGINS: readonly ComposerPlugin[] = [];

export interface UsePluginCommandsResult extends SuggestionList<ComposerPlugin> {
  roster: readonly ComposerPlugin[];
  onTriggerChange: (next: AtTriggerState) => void;
}

export function usePluginCommands({
  enabled,
  accountScope,
  executorId,
  workingDir,
  composerRef,
}: {
  enabled: boolean;
  accountScope: string | null | undefined;
  executorId: string;
  workingDir: string | null | undefined;
  composerRef: RefObject<MarkdownComposerHandle | null>;
}): UsePluginCommandsResult {
  const root = workingDir?.trim() ?? '';
  const scope =
    enabled && executorId && !isSharedTaskPeer(executorId)
      ? `${accountScope ?? ''}\u0000${executorId}\u0000${root}`
      : '';
  const [trigger, setTrigger] = useState<AtTriggerState>(NO_AT_TRIGGER);
  const [roster, setRoster] = useState({ scope: '', plugins: NO_PLUGINS });
  const active = trigger.kind === 'plugin' ? trigger : null;
  const from = active?.from ?? null;
  const [closed, onClose] = useClosedTrigger(from);

  useEffect(() => {
    if (!scope || from === null) return;
    let current = true;
    api.listComposerPlugins(executorId, root).then(
      (plugins) => {
        if (current) setRoster({ scope, plugins });
      },
      () => {
        if (current) setRoster({ scope, plugins: NO_PLUGINS });
      },
    );
    return () => {
      current = false;
    };
  }, [executorId, from, root, scope]);

  const plugins = roster.scope === scope ? roster.plugins : NO_PLUGINS;
  const items = useMemo(
    () => (active && scope && !closed ? filterComposerPlugins(plugins, active.query) : NO_PLUGINS),
    [active, closed, plugins, scope],
  );
  const onSelect = useCallback(
    (plugin: ComposerPlugin) => {
      if (active) composerRef.current?.placePluginCommand(active, plugin, plugins);
    },
    [active, composerRef, plugins],
  );
  return {
    ...useSuggestionList({ items, query: active?.query ?? null, onSelect, onClose }),
    roster: plugins,
    onTriggerChange: setTrigger,
  };
}
