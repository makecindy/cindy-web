import { useEffect, useRef, useState } from 'react';
import { FolderClosed, Plus, X } from 'lucide-react';
import type { ProjectDirectory } from '@cindy/maker-shared/project-alias-sync';
import { api } from '../api';
import { useI18n } from '../i18n';
import {
  MAX_PROJECT_DIRECTORIES,
  directoryKey,
  overlapsDirectory,
  type ProjectSummary,
} from '../projects';
import { ActionModal } from './ActionModal';
import { formatWorkdirDisplay } from './ComposerPickers';
import { FolderPathField, useFolderPathBrowser } from './FolderPathField';
import { ProjectError } from './ProjectError';

type Access = ProjectDirectory['access'];

const ACCESS_LABELS = {
  read: 'projects.directories.readOnly',
  write: 'projects.directories.readWrite',
} as const;

/** A device checks the whole list on every edit, so one directory that is gone stops the others. */
function DirectoryError({ message }: { message: string }) {
  const missing = /\bENOENT\b/.test(message);
  return <ProjectError message={message} reason={missing ? 'projects.directories.missing' : undefined} />;
}

/**
 * Chooses a directory and what tasks may do there. The two buttons are the choice itself, so
 * nothing is ever granted by a default the user did not notice.
 */
function AddDirectoryModal({
  project,
  directories,
  onClose,
  onSaved,
}: {
  project: ProjectSummary;
  directories: readonly ProjectDirectory[];
  onClose: () => void;
  onSaved: (directories: ProjectDirectory[]) => void;
}) {
  const { t } = useI18n();
  const [saving, setSaving] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pathRef = useRef<HTMLInputElement | null>(null);
  const readOnlyRef = useRef<HTMLButtonElement | null>(null);
  const browser = useFolderPathBrowser({
    deviceId: project.deviceId,
    platform: project.platform,
    inputRef: pathRef,
    disabled: saving !== null,
    allowCreate: false,
    onError: setError,
  });
  // While a row below is highlighted, the user may take that one for the choice, not its parent.
  const path = browser.active < 0 ? (browser.choice?.path ?? null) : null;
  const keyOf = (dir: string) => directoryKey(dir, project.platform);
  // Choosing one that is already here changes what tasks may do in it.
  const current = path ? directories.find((entry) => keyOf(entry.path) === keyOf(path)) : undefined;
  const overlaps =
    path !== null &&
    [project.dir, ...directories.filter((entry) => entry !== current).map((entry) => entry.path)].some(
      (other) => overlapsDirectory(path, other, project.platform),
    );

  const full = !current && directories.length >= MAX_PROJECT_DIRECTORIES;
  const refused = !path || overlaps || full;

  const save = async (access: Access) => {
    if (refused || saving) return;
    setSaving(access);
    setError(null);
    try {
      onSaved(await api.editProjectDirectory(project.deviceId, project.dir, { path, access, askedAt: Date.now() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(null);
    }
  };

  const accessButton = (access: Access, className: string) => (
    <button
      ref={access === 'read' ? readOnlyRef : undefined}
      type="button"
      className={className}
      disabled={refused || saving !== null || current?.access === access}
      onClick={() => void save(access)}
    >
      {saving === access && <span className="nara-working-light" aria-hidden="true" />}
      {t(ACCESS_LABELS[access])}
    </button>
  );

  return (
    <ActionModal
      title={t('projects.directories.add')}
      titleId="nara-project-directory-title"
      className="nara-new-project-modal"
      footerClassName="is-wrapping"
      onClose={onClose}
      closeLabel={t('newThread.close')}
      closeDisabled={saving !== null}
      initialFocusRef={pathRef}
      footer={
        <>
          {accessButton('write', 'nara-btn-secondary')}
          {accessButton('read', 'nara-btn-primary')}
        </>
      }
    >
      <FolderPathField
        browser={browser}
        idPrefix="nara-project-directory"
        onConfirm={() => readOnlyRef.current?.focus()}
      />
      <p className="nara-action-modal-desc">
        {path && full
          ? t('projects.directories.limit', { max: MAX_PROJECT_DIRECTORIES })
          : t(overlaps ? 'projects.directories.overlap' : 'projects.directories.hint')}
      </p>
      {error && <DirectoryError message={error} />}
    </ActionModal>
  );
}

/** The directories besides its own that a project gives to all of its tasks. */
export function ProjectDirectories({
  project,
  directories: listed,
  onChanged,
}: {
  project: ProjectSummary;
  directories: readonly ProjectDirectory[];
  onChanged: (deviceId: string) => void;
}) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  // The answer to an edit is here before the device's list is read again; any later read wins.
  const [answer, setAnswer] = useState<{ directories: ProjectDirectory[]; over: object | null } | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);

  const sourceRef = useRef(project.directoriesSource);
  sourceRef.current = project.directoriesSource;
  const directories =
    answer && answer.over === project.directoriesSource ? answer.directories : listed;

  // A removed directory takes the focused button with it.
  const wasRemoving = useRef(false);
  useEffect(() => {
    if (wasRemoving.current && removing === null && document.activeElement === document.body) {
      addRef.current?.focus({ preventScroll: true });
    }
    wasRemoving.current = removing !== null;
  }, [removing]);

  const settle = (kept: ProjectDirectory[]) => {
    setAnswer({ directories: kept, over: sourceRef.current });
    setChanged(true);
    onChanged(project.deviceId);
  };

  const remove = async (path: string) => {
    if (removing !== null) return;
    setRemoving(path);
    setError(null);
    try {
      settle(await api.editProjectDirectory(project.deviceId, project.dir, { path, access: null, askedAt: Date.now() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setRemoving(null);
  };

  const online = project.deviceOnline;
  const whenOffline = (label: string) =>
    online ? label : t('threads.offlineTooltip', { title: label, device: project.deviceName });
  const addLabel = t('projects.directories.add');

  return (
    <section className="nara-auto-section">
      <div className="nara-auto-section-head">
        <h2 className="nara-auto-section-title">{t('projects.directories.title')}</h2>
        <button
          ref={addRef}
          type="button"
          className="nara-icon-btn nara-project-directories-add"
          disabled={!online || project.folderMissing}
          onClick={() => {
            setError(null);
            setAdding(true);
          }}
          title={whenOffline(addLabel)}
          aria-label={addLabel}
        >
          <Plus size={14} />
        </button>
      </div>
      {directories.length > 0 && (
        <ul className="nara-project-thread-list nara-project-directories">
          {directories.map(({ path, access }) => {
            const label = t('projects.directories.remove', { name: formatWorkdirDisplay(path).basename });
            return (
              <li key={path}>
                <FolderClosed size={13} aria-hidden="true" />
                <span className="nara-project-directory-path">{path}</span>
                <span className="nara-project-fact-muted">{t(ACCESS_LABELS[access])}</span>
                <button
                  type="button"
                  className="nara-icon-btn"
                  disabled={!online}
                  aria-disabled={removing !== null || undefined}
                  aria-busy={removing === path || undefined}
                  onClick={() => void remove(path)}
                  title={whenOffline(label)}
                  aria-label={label}
                >
                  {removing === path ? (
                    <span className="nara-working-light" aria-hidden="true" />
                  ) : (
                    <X size={14} />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <DirectoryError message={error} />}
      {(directories.length > 0 || changed) && (
        <p className="nara-project-directories-hint">{t('projects.directories.hint')}</p>
      )}
      {adding && (
        <AddDirectoryModal
          project={project}
          directories={directories}
          onClose={() => setAdding(false)}
          onSaved={(kept) => {
            setAdding(false);
            settle(kept);
          }}
        />
      )}
    </section>
  );
}
