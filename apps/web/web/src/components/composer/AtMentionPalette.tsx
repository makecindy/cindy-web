import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { File, Folder, Plug } from 'lucide-react';
import { formatGhostCommandInsertion } from '@cindy/maker-shared/ghost-command';
import { useI18n } from '../../i18n';
import type { AtResource } from '../../sessionControl';
import type { UsePluginCommandsResult } from '../../usePluginCommands';
import { suggestionOptionId, type SuggestionList } from '../../useSuggestionList';
import { useDismissableLayer } from '../useDismissableLayer';
import { usePaletteLayout } from '../usePaletteLayout';

function parentPath(relPath: string): string {
  const cut = Math.max(relPath.lastIndexOf('/'), relPath.lastIndexOf('\\'));
  return cut > 0 ? relPath.slice(0, cut) : '';
}

interface SuggestionRow {
  key: string;
  label: string;
  icon: ReactNode;
  name: string;
  detail: string | null;
}

function SuggestionPalette<T>({
  list,
  label,
  row,
  composerContainerRef,
}: {
  list: SuggestionList<T>;
  label: string;
  row: (item: T) => SuggestionRow;
  composerContainerRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const focusedRef = useRef<HTMLButtonElement | null>(null);
  const { items, focusedIndex, listboxId, setFocusedIndex, onSelect, onClose } = list;
  const layout = usePaletteLayout(rootRef, composerContainerRef, 300, items.length);
  const rootClass = `nara-slash-palette-root${layout.openDownward ? ' is-downward' : ''}`;

  useDismissableLayer({
    refs: [rootRef, composerContainerRef],
    pointerEvent: 'mousedown',
    pointerTarget: 'document',
    onPointerDownOutside: onClose,
  });

  useEffect(() => {
    focusedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [focusedIndex, items]);

  if (list.noMatch) {
    return (
      <div ref={rootRef} className={rootClass}>
        <div role="status" className="nara-slash-palette-panel nara-at-none">
          {t('threadFind.none')}
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={rootClass}>
      <div
        id={listboxId}
        role="listbox"
        aria-label={label}
        className="nara-slash-palette-panel"
        style={{ maxHeight: layout.maxHeight }}
      >
        {items.map((item, index) => {
          const { key, label: rowLabel, icon, name, detail } = row(item);
          const focused = index === focusedIndex;
          return (
            <button
              key={key}
              ref={focused ? focusedRef : undefined}
              id={suggestionOptionId(listboxId, index)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={focused}
              aria-label={rowLabel}
              className={`nara-slash-palette-row nara-at-row ${focused ? 'is-focused' : ''}`}
              onMouseDown={(event) => {
                if (event.button === 0) event.preventDefault();
              }}
              onMouseEnter={() => setFocusedIndex(index)}
              onClick={() => onSelect(item)}
            >
              {icon}
              <span className="nara-at-name">{name}</span>
              {detail && <span className="nara-at-parent">{detail}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const fileRow = (item: AtResource): SuggestionRow => {
  const Icon = item.type === 'dir' ? Folder : File;
  return {
    key: `${item.type}:${item.relPath}`,
    label: item.relPath,
    icon: <Icon size={14} aria-hidden="true" />,
    name: item.name,
    detail: parentPath(item.relPath),
  };
};

export function AtMentionPalette({
  mentions,
  composerContainerRef,
}: {
  mentions: SuggestionList<AtResource>;
  composerContainerRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  return (
    <SuggestionPalette
      list={mentions}
      label={t('atMention.label')}
      row={fileRow}
      composerContainerRef={composerContainerRef}
    />
  );
}

export function PluginCommandPalette({
  plugins,
  composerContainerRef,
}: {
  plugins: UsePluginCommandsResult;
  composerContainerRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  return (
    <SuggestionPalette
      list={plugins}
      label={t('settings.tab.plugins')}
      row={(plugin) => {
        const command = formatGhostCommandInsertion(plugin, plugins.roster);
        return {
          key: `${plugin.namespace ?? ''}/${plugin.manifest.id}`,
          label: `${plugin.manifest.name} ${command}`,
          icon: plugin.iconDataUrl ? (
            <img className="nara-at-icon" src={plugin.iconDataUrl} alt="" />
          ) : (
            <Plug size={14} aria-hidden="true" />
          ),
          name: plugin.manifest.name,
          detail: command,
        };
      }}
      composerContainerRef={composerContainerRef}
    />
  );
}
