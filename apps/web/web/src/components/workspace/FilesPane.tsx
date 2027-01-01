import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowUpRight,
  ChevronRight,
  CloudOff,
  File as FileIcon,
  FileSearch,
  FolderClosed,
  FolderOpen,
  Search,
  TextSearch,
  X,
} from 'lucide-react';
import type { DesktopMediaContext } from '../../desktopMedia';
import { registerAccountCacheReset } from '../../accountCacheReset';
import { resolveFilePreviewTarget, type FilePreviewTarget } from '../../filePreview';
import { useI18n } from '../../i18n';
import { isImeComposing } from '../../ime';
import type { AtResource } from '../../sessionControl';
import { copyTextToClipboard } from '../../threadContextMenuModel';
import type { ThreadFeatureTab } from '../../threadTabs';
import {
  FileBrowserError,
  joinWorkdir,
  rankFiles,
  readDirectory,
  readFileIndex,
  searchFileContents,
  type ContentSearchResult,
  type FileEntry,
  type FileIndex,
} from '../../workspace/files';
import { useSilentResource } from '../../workspace/useSilentResource';
import { FileGlyph } from '../FileGlyph';
import { Reveal } from '../Reveal';
import { SplitPath } from './ChangeMarks';
import { FileRow, useFileMenu, type FileMenu } from './FileRow';
import { SideFilePreview } from './WorkspacePanels';
import { WorkspaceLoading, WorkspaceNotice } from './WorkspaceNotice';

const SIDE_PREVIEW_MIN_WIDTH = 720;
const SEARCH_DELAY_MS = 320;
const MIN_CONTENT_QUERY = 2;
const MAX_PANE_MEMORY = 64;

type SearchMode = 'name' | 'content';

interface PaneMemory {
  expanded: ReadonlySet<string>;
  selected: string | null;
  selectedLine: number | null;
  query: string;
  mode: SearchMode;
  scrollTop: number;
}

const DEFAULT_MEMORY: Readonly<PaneMemory> = {
  expanded: new Set(),
  selected: null,
  selectedLine: null,
  query: '',
  mode: 'name',
  scrollTop: 0,
};

const paneMemory = new Map<string, PaneMemory>();
const memoryResetListeners = new Set<() => void>();
let memoryResetEpoch = 0;

function subscribeMemoryReset(listener: () => void): () => void {
  memoryResetListeners.add(listener);
  return () => {
    memoryResetListeners.delete(listener);
  };
}

function getMemoryResetEpoch(): number {
  return memoryResetEpoch;
}

function readMemory(key: string): Readonly<PaneMemory> {
  return paneMemory.get(key) ?? DEFAULT_MEMORY;
}

function writeMemory(key: string): PaneMemory {
  const existing = paneMemory.get(key);
  if (existing) {
    paneMemory.delete(key);
    paneMemory.set(key, existing);
    return existing;
  }
  const memory: PaneMemory = {
    expanded: new Set(),
    selected: null,
    selectedLine: null,
    query: '',
    mode: 'name',
    scrollTop: 0,
  };
  paneMemory.set(key, memory);
  while (paneMemory.size > MAX_PANE_MEMORY) {
    const oldest = paneMemory.keys().next().value;
    if (oldest === undefined) break;
    paneMemory.delete(oldest);
  }
  return memory;
}

export function clearFilesPaneMemory(): void {
  memoryResetEpoch += 1;
  paneMemory.clear();
  for (const listener of [...memoryResetListeners]) listener();
}

registerAccountCacheReset(clearFilesPaneMemory);

export interface FilesPaneProps {
  deviceId: string;
  workingDir: string;
  online: boolean;
  running: boolean;
  mediaContext: DesktopMediaContext;
  /** `images` are the image files of the same folder when `target` is one of them. */
  onOpenFile: (target: FilePreviewTarget, images?: readonly FilePreviewTarget[]) => void;
  renderPreview: (tab: ThreadFeatureTab) => ReactNode;
  /** Absent while the task takes no input. */
  onAddToMessage?: (resource: AtResource) => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}

const fileResource = (relPath: string): AtResource => ({
  type: 'file',
  name: relPath.split(/[\\/]/).at(-1) || relPath,
  relPath,
});

interface TreeContext {
  deviceId: string;
  workingDir: string;
  online: boolean;
  running: boolean;
  expanded: ReadonlySet<string>;
  selected: string | null;
  onToggle: (relPath: string) => void;
  onOpen: (relPath: string, folder: readonly string[]) => void;
  menu: FileMenu;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The files of the same folder that `keep` accepts, in the order the tree shows them. */
function filesBeside(relPath: string, files: readonly string[], keep: (path: string) => boolean): string[] {
  const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const folder = folderOf(relPath);
  return files
    .filter((path) => folderOf(path) === folder && keep(path))
    .sort(byName.compare);
}

function describeError(error: unknown): 'workspace.unsupported' | 'workspace.files.tooLarge' | 'workspace.files.failed' {
  if (error instanceof FileBrowserError) {
    if (error.unsupported) return 'workspace.unsupported';
    if (error.message.includes('DIRECTORY_TOO_LARGE')) return 'workspace.files.tooLarge';
  }
  return 'workspace.files.failed';
}

function TreeLevel({ relPath, depth, tree }: { relPath: string; depth: number; tree: TreeContext }) {
  const { t } = useI18n();
  const { deviceId, workingDir, online, running } = tree;
  const listing = useSilentResource<FileEntry[]>({
    key: `dir:${deviceId}:${workingDir}:${relPath}`,
    load: () => readDirectory(deviceId, workingDir, relPath),
    enabled: online,
    running,
  });
  if (!listing.data) {
    if (listing.error) {
      const label = describeError(listing.error);
      return (
        <WorkspaceNotice onRetry={label === 'workspace.files.failed' ? listing.refresh : undefined}>
          {t(label)}
        </WorkspaceNotice>
      );
    }
    return online ? (
      <WorkspaceLoading label={t('workspace.files.loading')} />
    ) : (
      <WorkspaceNotice icon={<CloudOff size={20} />}>{t('remoteDesktop.offline')}</WorkspaceNotice>
    );
  }
  if (listing.data.length === 0) {
    return <div className="nara-tree-empty">{t('workspace.files.empty')}</div>;
  }
  const files = listing.data.filter((entry) => !entry.directory).map((entry) => entry.relPath);
  return listing.data.map((entry) => (
    <TreeRow key={entry.relPath} entry={entry} folder={files} depth={depth} tree={tree} />
  ));
}

function TreeRow({ entry, folder, depth, tree }: {
  entry: FileEntry;
  folder: readonly string[];
  depth: number;
  tree: TreeContext;
}) {
  const open = entry.directory && tree.expanded.has(entry.relPath);
  const selected = tree.selected === entry.relPath;
  return (
    <>
      <FileRow
        resource={{ type: entry.directory ? 'dir' : 'file', name: entry.name, relPath: entry.relPath }}
        menu={tree.menu}
      >
        <button
          type="button"
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={entry.directory ? open : undefined}
          aria-selected={selected}
          className={`nara-tree-row${selected ? ' is-selected' : ''}`}
          style={{ paddingInlineStart: `calc(8px + ${depth} * var(--tree-indent))` }}
          data-tree-path={entry.relPath}
          title={entry.relPath}
          tabIndex={-1}
          onClick={() => (entry.directory ? tree.onToggle(entry.relPath) : tree.onOpen(entry.relPath, folder))}
        >
          {entry.directory ? (
            <ChevronRight
              size={12}
              className={`nara-tree-chevron${open ? ' is-open' : ''}`}
              aria-hidden="true"
            />
          ) : (
            <span className="nara-tree-chevron" aria-hidden="true" />
          )}
          <span className="nara-tree-glyph" aria-hidden="true">
            {entry.directory ? (
              open ? (
                <FolderOpen size={14} />
              ) : (
                <FolderClosed size={14} />
              )
            ) : (
              <FileGlyph fileName={entry.name} size={14} />
            )}
          </span>
          <span className="nara-tree-name">{entry.name}</span>
        </button>
      </FileRow>
      {entry.directory && (
        <Reveal open={open}>
          <div role="group">
            <TreeLevel relPath={entry.relPath} depth={depth + 1} tree={tree} />
          </div>
        </Reveal>
      )}
    </>
  );
}

function useSettledValue(value: string, delay: number, resetKey: string): string {
  const [settled, setSettled] = useState({ key: resetKey, value });
  if (settled.key !== resetKey) {
    setSettled({ key: resetKey, value });
  }
  const active = settled.key === resetKey ? settled.value : value;
  useEffect(() => {
    if (value === active) return;
    const timer = window.setTimeout(() => setSettled({ key: resetKey, value }), delay);
    return () => window.clearTimeout(timer);
  }, [value, active, delay, resetKey]);
  return active;
}

function MatchedLine({ text, query }: { text: string; query: string }) {
  const trimmed = text.replace(/^\s+/, '');
  const at = trimmed.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return <>{trimmed.slice(0, 240)}</>;
  const from = Math.max(0, at - 40);
  return (
    <>
      {from > 0 && '…'}
      {trimmed.slice(from, at)}
      <mark>{trimmed.slice(at, at + query.length)}</mark>
      {trimmed.slice(at + query.length, at + query.length + 200)}
    </>
  );
}

function moveTreeFocus(event: ReactKeyboardEvent<HTMLDivElement>): void {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('.nara-tree-row, .nara-ws-hit')];
  const focused = document.activeElement as HTMLElement;
  // From the button at the end of a row, keys move from that row.
  const index = rows.indexOf(
    focused.closest('.nara-file-row')?.querySelector<HTMLElement>('.nara-tree-row, .nara-ws-hit') ?? focused,
  );
  const row = rows[index];
  const level = Number(row?.getAttribute('aria-level') ?? 0);
  let next: HTMLElement | undefined;
  switch (event.key) {
    case 'ArrowDown':
      next = rows[index + 1];
      break;
    case 'ArrowUp':
      next = rows[Math.max(0, index - 1)];
      break;
    case 'Home':
      next = rows[0];
      break;
    case 'End':
      next = rows[rows.length - 1];
      break;
    case 'ArrowRight':
      if (row?.getAttribute('aria-expanded') === 'false') row.click();
      else if (row?.getAttribute('aria-expanded') === 'true') next = rows[index + 1];
      else return;
      break;
    case 'ArrowLeft':
      if (row?.getAttribute('aria-expanded') === 'true') row.click();
      else {
        next = rows
          .slice(0, Math.max(0, index))
          .reverse()
          .find((candidate) => Number(candidate.getAttribute('aria-level')) === level - 1);
      }
      break;
    default:
      return;
  }
  event.preventDefault();
  next?.focus();
}

export function FilesPane({
  deviceId,
  workingDir,
  online,
  running,
  mediaContext,
  onOpenFile,
  renderPreview,
  onAddToMessage,
  onToast,
}: FilesPaneProps) {
  const { t } = useI18n();
  const resetEpoch = useSyncExternalStore(subscribeMemoryReset, getMemoryResetEpoch);
  const memoryKey = `${deviceId}:${workingDir}`;
  const stateKey = `${resetEpoch}\0${memoryKey}`;
  const memory = readMemory(memoryKey);
  const [paneState, setPaneState] = useState<{
    key: string;
    expanded: ReadonlySet<string>;
    selected: string | null;
    selectedLine: number | null;
    query: string;
    mode: SearchMode;
  }>(() => ({
    key: stateKey,
    expanded: memory.expanded,
    selected: memory.selected,
    selectedLine: memory.selectedLine,
    query: memory.query,
    mode: memory.mode,
  }));
  if (paneState.key !== stateKey) {
    setPaneState({
      key: stateKey,
      expanded: memory.expanded,
      selected: memory.selected,
      selectedLine: memory.selectedLine,
      query: memory.query,
      mode: memory.mode,
    });
  }
  const activeState =
    paneState.key === stateKey
      ? paneState
      : {
          key: stateKey,
          expanded: memory.expanded,
          selected: memory.selected,
          selectedLine: memory.selectedLine,
          query: memory.query,
          mode: memory.mode,
        };
  const { expanded, selected, selectedLine, query, mode } = activeState;
  const [wide, setWide] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const updateQuery = (nextQuery: string) => {
    const nextMemory = writeMemory(memoryKey);
    nextMemory.query = nextQuery;
    setPaneState((prev) => {
      const base =
        prev.key === stateKey
          ? prev
          : {
              key: stateKey,
              expanded: nextMemory.expanded,
              selected: nextMemory.selected,
              selectedLine: nextMemory.selectedLine,
              query: nextMemory.query,
              mode: nextMemory.mode,
            };
      return { ...base, query: nextQuery };
    });
  };

  const updateMode = (nextMode: SearchMode) => {
    const nextMemory = writeMemory(memoryKey);
    nextMemory.mode = nextMode;
    setPaneState((prev) => {
      const base =
        prev.key === stateKey
          ? prev
          : {
              key: stateKey,
              expanded: nextMemory.expanded,
              selected: nextMemory.selected,
              selectedLine: nextMemory.selectedLine,
              query: nextMemory.query,
              mode: nextMemory.mode,
            };
      return { ...base, mode: nextMode };
    });
  };

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setWide(root.clientWidth >= SIDE_PREVIEW_MIN_WIDTH);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = readMemory(memoryKey).scrollTop;
  }, [memoryKey, resetEpoch]);

  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;
  const deferredQuery = useDeferredValue(trimmedQuery);
  const settledQuery = useSettledValue(trimmedQuery, SEARCH_DELAY_MS, stateKey);
  const contentQuery = mode === 'content' && settledQuery.length >= MIN_CONTENT_QUERY ? settledQuery : null;

  const index = useSilentResource<FileIndex>({
    key: searching && mode === 'name' ? `index:${memoryKey}` : null,
    load: () => readFileIndex(deviceId, workingDir),
    enabled: online && searching && mode === 'name',
    running,
  });
  const contents = useSilentResource<ContentSearchResult>({
    key: contentQuery === null ? null : `search:${memoryKey}:${contentQuery}`,
    load: () => searchFileContents(deviceId, workingDir, contentQuery ?? ''),
    enabled: online && contentQuery !== null,
  });
  const nameHits = useMemo(
    () => (index.data ? rankFiles(index.data.files, deferredQuery) : []),
    [index.data, deferredQuery],
  );

  const targetFor = (relPath: string, line: number | null): FilePreviewTarget | null => {
    const target = resolveFilePreviewTarget(joinWorkdir(workingDir, relPath), mediaContext);
    return target && line !== null && target.kind === 'text' ? { ...target, line } : target;
  };

  const openPath = (relPath: string, line: number | null = null, folder: () => readonly string[] = () => []) => {
    const target = targetFor(relPath, line);
    if (!target) return;
    const nextMemory = writeMemory(memoryKey);
    nextMemory.selected = relPath;
    nextMemory.selectedLine = line;
    setPaneState((prev) => {
      const base =
        prev.key === stateKey
          ? prev
          : {
              key: stateKey,
              expanded: nextMemory.expanded,
              selected: nextMemory.selected,
              selectedLine: nextMemory.selectedLine,
              query: nextMemory.query,
              mode: nextMemory.mode,
            };
      return { ...base, selected: relPath, selectedLine: line };
    });
    if (target.kind === 'image') {
      onOpenFile(target, folder().flatMap((path) => {
        const image = targetFor(path, null);
        return image?.kind === 'image' ? [image] : [];
      }));
    } else if (!wide) onOpenFile(target);
  };

  const toggleDirectory = (relPath: string) => {
    setPaneState((prev) => {
      const nextMemory = writeMemory(memoryKey);
      const base =
        prev.key === stateKey
          ? prev
          : {
              key: stateKey,
              expanded: nextMemory.expanded,
              selected: nextMemory.selected,
              selectedLine: nextMemory.selectedLine,
              query: nextMemory.query,
              mode: nextMemory.mode,
            };
      const next = new Set(base.expanded);
      if (!next.delete(relPath)) next.add(relPath);
      nextMemory.expanded = next;
      return { ...base, expanded: next };
    });
  };

  const selectedTarget = selected ? targetFor(selected, selectedLine) : null;
  const previewTarget = wide && selectedTarget?.kind !== 'image' ? selectedTarget : null;
  const fileMenu = useFileMenu({
    onAddToMessage,
    onCopyPath: (relPath) => {
      void copyTextToClipboard(joinWorkdir(workingDir, relPath)).then((ok) =>
        onToast?.(t(ok ? 'thread.sidebar.copied' : 'ghostCard.copyFailed'), ok ? 'info' : 'error'),
      );
    },
  });
  const tree: TreeContext = {
    deviceId,
    workingDir,
    online,
    running,
    expanded,
    selected,
    onToggle: toggleDirectory,
    onOpen: (relPath, folder) => openPath(relPath, null, () => folder),
    menu: fileMenu,
  };

  const renderResults = (): ReactNode => {
    if (!online) {
      return <WorkspaceNotice icon={<CloudOff size={20} />}>{t('remoteDesktop.offline')}</WorkspaceNotice>;
    }
    if (mode === 'name') {
      if (index.error && !index.data) {
        return <WorkspaceNotice onRetry={index.refresh}>{t(describeError(index.error))}</WorkspaceNotice>;
      }
      if (!index.data) return <WorkspaceLoading label={t('workspace.files.loading')} />;
      if (nameHits.length === 0) {
        return <WorkspaceNotice icon={<FileSearch size={20} />}>{t('workspace.files.noMatches')}</WorkspaceNotice>;
      }
      return nameHits.map((relPath) => (
        <FileRow key={relPath} resource={fileResource(relPath)} menu={fileMenu}>
          <button
            type="button"
            className={`nara-ws-hit${selected === relPath ? ' is-selected' : ''}`}
            aria-current={selected === relPath ? 'true' : undefined}
            title={relPath}
            onClick={() => openPath(relPath, null, () =>
              filesBeside(relPath, index.data?.files ?? [], (path) => targetFor(path, null)?.kind === 'image'))}
          >
            <span className="nara-tree-glyph" aria-hidden="true">
              <FileGlyph fileName={relPath} size={14} />
            </span>
            <SplitPath path={relPath} />
          </button>
        </FileRow>
      ));
    }
    if (trimmedQuery.length < MIN_CONTENT_QUERY) {
      return <WorkspaceNotice icon={<TextSearch size={20} />}>{t('workspace.files.keepTyping')}</WorkspaceNotice>;
    }
    if (contents.error && !contents.data) {
      return (
        <WorkspaceNotice onRetry={contents.refresh}>{t(describeError(contents.error))}</WorkspaceNotice>
      );
    }
    if (!contents.data) return <WorkspaceLoading label={t('workspace.files.loading')} />;
    if (contents.data.groups.length === 0) {
      return <WorkspaceNotice icon={<FileSearch size={20} />}>{t('workspace.files.noMatches')}</WorkspaceNotice>;
    }
    return (
      <>
        {contents.data.groups.map((group) => (
          <div key={group.relPath} className="nara-ws-hit-group">
            <FileRow resource={fileResource(group.relPath)} menu={fileMenu}>
              <button
                type="button"
                className="nara-ws-hit"
                title={group.relPath}
                onClick={() => openPath(group.relPath, group.matches[0]?.lineNumber ?? null)}
              >
                <span className="nara-tree-glyph" aria-hidden="true">
                  <FileGlyph fileName={group.relPath} size={14} />
                </span>
                <SplitPath path={group.relPath} />
              </button>
            </FileRow>
            {group.matches.map((match) => (
              <button
                key={match.lineNumber}
                type="button"
                className={`nara-ws-hit is-line${selected === group.relPath && selectedLine === match.lineNumber ? ' is-selected' : ''}`}
                aria-current={selected === group.relPath && selectedLine === match.lineNumber ? 'true' : undefined}
                onClick={() => openPath(group.relPath, match.lineNumber)}
              >
                <span className="nara-ws-hit-ln">{match.lineNumber}</span>
                <code>
                  <MatchedLine text={match.lineText} query={contentQuery ?? trimmedQuery} />
                </code>
              </button>
            ))}
          </div>
        ))}
        {contents.data.truncated && (
          <div className="nara-tree-empty">{t('workspace.files.truncated')}</div>
        )}
      </>
    );
  };

  const placeholder = t(mode === 'name' ? 'workspace.files.filter' : 'workspace.files.search');

  return (
    <div ref={rootRef} className={`nara-ws-pane nara-files${wide ? ' is-wide' : ''}`}>
      <div className="nara-files-side">
        <div className="nara-files-search">
          <label className="nara-files-field">
            <Search size={14} aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              inputMode="search"
              value={query}
              placeholder={placeholder}
              aria-label={placeholder}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => updateQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  updateQuery('');
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  listRef.current?.querySelector<HTMLElement>('.nara-tree-row, .nara-ws-hit')?.focus();
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="nara-icon-btn"
                title={t('workspace.files.clear')}
                aria-label={t('workspace.files.clear')}
                onClick={() => {
                  updateQuery('');
                  inputRef.current?.focus();
                }}
              >
                <X size={13} />
              </button>
            )}
          </label>
          <div className="nara-ws-segmented is-icons" role="group">
            {(
              [
                ['name', 'workspace.files.byName', FileIcon],
                ['content', 'workspace.files.byContent', TextSearch],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                type="button"
                className={`nara-ws-segment${mode === value ? ' is-on' : ''}`}
                aria-pressed={mode === value}
                title={t(label)}
                aria-label={t(label)}
                onClick={() => {
                  updateMode(value);
                  inputRef.current?.focus();
                }}
              >
                <Icon size={14} />
              </button>
            ))}
          </div>
        </div>
        <div
          ref={listRef}
          className="nara-files-list"
          onScroll={(event) => {
            writeMemory(memoryKey).scrollTop = event.currentTarget.scrollTop;
          }}
          onKeyDown={moveTreeFocus}
        >
          {searching ? (
            renderResults()
          ) : (
            <div
              role="tree"
              aria-label={t('thread.tab.files')}
              tabIndex={0}
              className="nara-tree"
              onFocus={(event) => {
                if (event.target !== event.currentTarget) return;
                const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('.nara-tree-row')];
                (rows.find((row) => row.dataset.treePath === selected) ?? rows[0])?.focus({
                  preventScroll: true,
                });
              }}
            >
              <TreeLevel relPath="" depth={0} tree={tree} />
            </div>
          )}
        </div>
      </div>
      {wide && (
        <div className="nara-files-preview">
          {previewTarget ? (
            <>
              <button
                type="button"
                className="nara-icon-btn nara-files-detach"
                title={t('workspace.files.openTab')}
                aria-label={t('workspace.files.openTab')}
                onClick={() => onOpenFile(previewTarget)}
              >
                <ArrowUpRight size={14} />
              </button>
              <SideFilePreview target={previewTarget} render={renderPreview} />
            </>
          ) : (
            <WorkspaceNotice icon={<FileIcon size={20} />}>{t('workspace.files.pick')}</WorkspaceNotice>
          )}
        </div>
      )}
      {fileMenu.menu}
    </div>
  );
}
