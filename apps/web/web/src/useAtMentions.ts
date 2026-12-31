import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { api } from './api';
import {
  NO_AT_TRIGGER,
  atResourceText,
  atResourcesFromFiles,
  filterAtResources,
  type AtTriggerState,
} from './atMentionEditor';
import type { MarkdownComposerHandle } from './components/MarkdownComposer';
import { normalizeAgentKindToHarness } from './modelPickerPure';
import type { AtResource } from './sessionControl';
import { useClosedTrigger, useSuggestionList, type SuggestionList } from './useSuggestionList';
import { readFileIndex } from './workspace/files';

const SCAN_DEBOUNCE_MS = 120;
const VISIBLE_LIMIT = 40;
const NO_ITEMS: readonly AtResource[] = [];

export interface UseAtMentionsResult extends SuggestionList<AtResource> {
  onTriggerChange: (next: AtTriggerState) => void;
}

export function useAtMentions({
  enabled,
  executorId,
  agentKind,
  workingDir,
  composerRef,
}: {
  enabled: boolean;
  executorId: string;
  agentKind: string | null | undefined;
  workingDir: string | null | undefined;
  composerRef: RefObject<MarkdownComposerHandle | null>;
}): UseAtMentionsResult {
  const harness = normalizeAgentKindToHarness(agentKind);
  const root = workingDir?.trim() ?? '';
  const scope = enabled && executorId && harness && root ? `${executorId}\u0000${harness}\u0000${root}` : '';
  const [trigger, setTrigger] = useState<AtTriggerState>(NO_AT_TRIGGER);
  const [scan, setScan] = useState<{
    scope: string;
    items: readonly AtResource[];
    query: string;
  }>({
    scope: '',
    items: NO_ITEMS,
    query: '',
  });
  const [refusedScope, setRefusedScope] = useState('');
  const requestRef = useRef(0);
  const fileScanRef = useRef<{ scope: string; items: Promise<AtResource[] | null> } | null>(null);

  const query = trigger.kind === 'at' ? trigger.query : null;
  const from = trigger.kind === 'at' ? trigger.from : null;
  const [closed, onClose] = useClosedTrigger(from);
  const wanted = Boolean(scope) && query !== null && !closed && refusedScope !== scope;

  useEffect(() => {
    if (from === null) {
      setRefusedScope('');
      fileScanRef.current = null;
    }
  }, [from]);

  useEffect(() => {
    if (!wanted || query === null || !harness) return;
    const request = ++requestRef.current;
    const timer = window.setTimeout(
      () => {
        const fromFiles = () => {
          if (fileScanRef.current?.scope !== scope) {
            fileScanRef.current = {
              scope,
              items: readFileIndex(executorId, root).then(
                (index) => atResourcesFromFiles(index.files),
                () => null,
              ),
            };
          }
          return fileScanRef.current.items;
        };
        void (
          fileScanRef.current?.scope === scope
            ? fromFiles()
            : api
                .scanAtResources(executorId, harness, root, query)
                .then((found) => found ?? fromFiles())
        ).then((found) => {
          if (requestRef.current !== request) return;
          if (found === null) setRefusedScope(scope);
          else setScan({ scope, items: found, query });
        });
      },
      query ? SCAN_DEBOUNCE_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
      requestRef.current += 1;
    };
  }, [executorId, harness, query, root, scope, wanted]);

  const items = useMemo(
    () =>
      wanted && query !== null && scan.scope === scope
        ? filterAtResources(scan.items, query, VISIBLE_LIMIT)
        : NO_ITEMS,
    [query, scan, scope, wanted],
  );
  const noMatch =
    wanted &&
    items.length === 0 &&
    Boolean(query) &&
    scan.scope === scope &&
    query!.startsWith(scan.query) &&
    filterAtResources(scan.items, scan.query, 1).length === 0;
  const onSelect = useCallback(
    (item: AtResource) => {
      if (trigger.kind !== 'at') return;
      composerRef.current?.replaceRun(trigger, atResourceText(item));
    },
    [composerRef, trigger],
  );
  return {
    ...useSuggestionList({ items, query, noMatch, onSelect, onClose }),
    onTriggerChange: setTrigger,
  };
}
