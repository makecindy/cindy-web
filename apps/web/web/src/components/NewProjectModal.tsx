import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, FolderClosed } from 'lucide-react';
import {
  isExplicitProjectRepositoryAddress,
  parseProjectRepository,
  projectCreationDirectoryPreview,
} from '@cindy/maker-shared/project-alias-sync';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import { isAnswerLost } from '../net/uncertainDelivery';
import {
  canCloneProjects,
  canNameProjects,
  withoutCredentials,
  type ProjectFolderPreview,
} from '../projectImports';
import { PROJECT_DEVICE_OUTDATED, canCreateProjects, makeProjectId, projectPlatform } from '../projects';
import type { RunnerDevice, RunnerProjectCatalog } from '../types';
import type { DeviceProjectImport } from '../useProjectImports';
import { DevicePicker } from './ComposerPickers';
import { isImeComposing } from '../ime';
import { ActionModal } from './ActionModal';
import { Segmented } from './automation/Segmented';
import { FolderPathField, useFolderPathBrowser } from './FolderPathField';
import { ProjectError } from './ProjectError';

export { splitTypedPath } from './FolderPathField';

const SOURCES = ['folder', 'blank', 'repository'] as const;
type Source = (typeof SOURCES)[number];
const FOLDER_TAKEN = /directory preview changed/i;

function folderOf(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/**
 * Makes a project on one of the user's devices from a folder that is there (find it by typing its
 * path or clicking through the device's own folders, then name the project), from a name alone, or
 * from a Git repository. The device goes on cloning by itself, so the dialog closes once it started.
 */
export function NewProjectModal({
  runners,
  catalogs,
  imports = [],
  initialDeviceId,
  onClose,
  onCreated,
  onCloning,
}: {
  runners: readonly RunnerDevice[];
  catalogs: ReadonlyMap<string, RunnerProjectCatalog>;
  imports?: readonly DeviceProjectImport[];
  initialDeviceId?: string | null;
  onClose: () => void;
  /** `projectId` is null when the new project cannot be addressed; the overview still lists it. */
  onCreated: (projectId: string | null, deviceId: string) => void;
  onCloning: (deviceId: string) => void;
}) {
  const { t } = useI18n();
  /**
   * The folder of a request that may have gone through although no good answer came. Asking again
   * for the same one never makes a second project, so the dialog stays with its device.
   */
  const [unanswered, setUnanswered] = useState<{ deviceId: string; path: string; exists?: boolean } | null>(
    null,
  );
  const devices = useMemo(
    () =>
      runners.filter(
        (runner) =>
          runner.deviceId === unanswered?.deviceId ||
          (runner.online && runner.remoteControlEnabled && canCreateProjects(catalogs.get(runner.deviceId))),
      ),
    [runners, catalogs, unanswered],
  );
  const [deviceId, setDeviceId] = useState(
    () => devices.find((runner) => runner.deviceId === initialDeviceId)?.deviceId ?? devices[0]?.deviceId ?? '',
  );
  const [devicePickerOpen, setDevicePickerOpen] = useState(false);
  const [source, setSource] = useState<Source>('folder');
  const [step, setStep] = useState<'folder' | 'name'>('folder');
  const [address, setAddress] = useState('');
  const [secretRemoved, setSecretRemoved] = useState(false);
  const [shallow, setShallow] = useState(false);
  const [taken, setTaken] = useState<ProjectFolderPreview | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'folder' | 'project' | null>(null);
  const [error, setErrorState] = useState<{ message: string; reason?: MessageKey } | null>(null);
  const setError = (message: string | null, reason?: MessageKey) =>
    setErrorState(message === null ? null : { message, reason });
  const pathRef = useRef<HTMLInputElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);

  // A device that went away takes its folders with it; browsing moves to one still here.
  useEffect(() => {
    if (busy || devices.some((runner) => runner.deviceId === deviceId)) return;
    setDeviceId(devices[0]?.deviceId ?? '');
  }, [devices, deviceId, busy]);

  // Each device starts over from its own home folder.
  useEffect(() => {
    setStep('folder');
    setTaken(null);
    setUnanswered(null);
    setError(null);
  }, [deviceId]);

  const device = devices.find((runner) => runner.deviceId === deviceId);
  const platform = projectPlatform(device, catalogs.get(deviceId));

  useEffect(() => {
    if (step === 'name') nameRef.current?.focus();
    else pathRef.current?.focus();
  }, [step, deviceId]);

  const browser = useFolderPathBrowser({
    deviceId,
    platform,
    inputRef: pathRef,
    disabled: busy !== null,
    onCreatingChange: (creating) => setBusy(creating ? 'folder' : null),
    onError: setError,
  });
  const picked = browser.choice;
  const chosen = picked?.path ?? null;

  const createProject = async () => {
    if (!chosen || busy) return;
    setBusy('project');
    setError(null);
    try {
      const trimmed = name.trim();
      const { dir: added } = await api.saveRunnerProject(deviceId, {
        dir: chosen,
        create: true,
        ...(trimmed ? { name: trimmed } : {}),
      });
      onCreated(makeProjectId(deviceId, added, projectPlatform(device, catalogs.get(deviceId))), deviceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  };

  const catalog = catalogs.get(deviceId);
  const repository = parseProjectRepository(address);
  const typedName = name.trim();
  const supported =
    source === 'folder' ||
    (source === 'blank' ? canNameProjects(catalog) : canCloneProjects(catalog?.settings));
  const newFolder = source === 'folder' ? '' : typedName || (source === 'repository' ? (repository?.name ?? '') : '');
  const newLocation = projectCreationDirectoryPreview(catalog?.settings?.creationRoot, platform, newFolder);
  const ready = supported && (source === 'blank' ? newFolder !== '' : address.trim() !== '');

  /** What was asked for changed, so nothing said about the last request holds any more. */
  const startOver = () => {
    setTaken(null);
    setUnanswered(null);
    setError(null);
  };
  const changeAddress = (text: string) => {
    const clean = withoutCredentials(text);
    startOver();
    setAddress(clean);
    setSecretRemoved(clean !== text || (secretRemoved && clean !== ''));
  };
  const changeName = (text: string) => {
    startOver();
    const typed = withoutCredentials(text);
    if (source === 'blank' && isExplicitProjectRepositoryAddress(typed) && parseProjectRepository(typed)) {
      setSource('repository');
      setName('');
      changeAddress(text);
      window.requestAnimationFrame(() => addressRef.current?.focus());
    } else {
      setName(typed.slice(0, 80));
    }
  };
  const fail = (err: unknown, lost: boolean) =>
    setError(
      err instanceof Error ? err.message : String(err),
      lost
        ? 'projects.unanswered'
        : /too many (?:project|repository) imports/i.test(String(err))
          ? 'projects.clone.err.tooMany'
          : FOLDER_TAKEN.test(String(err))
            ? 'projects.clone.err.notEmpty'
            : undefined,
    );
  const projectAt = (dir: string) => makeProjectId(deviceId, dir, platform);

  const createNamed = async (choice?: { path: string; exists: boolean }) => {
    if (!ready || busy) return;
    setBusy('project');
    setError(null);
    const again = unanswered !== null;
    let made = false;
    try {
      const target = unanswered ?? choice;
      let path = target?.path;
      if (!path || (!again && !target?.exists)) {
        const preview = await api.previewProjectFolder(deviceId, newFolder);
        // Also when the folder that was offered is taken by now.
        if (path ? path !== preview.availablePath : preview.existing) {
          setTaken(preview);
          return;
        }
        path = preview.availablePath;
      }
      // Both steps can be repeated for the same folder without harm.
      setUnanswered({ deviceId, path, exists: target?.exists });
      const dir = target?.exists ? path : await api.createRunnerDirectory(deviceId, path);
      made = !target?.exists;
      const { dir: added } = await api.saveRunnerProject(deviceId, {
        dir,
        create: true,
        ...(newFolder !== folderOf(dir) ? { name: newFolder } : {}),
      });
      onCreated(projectAt(added), deviceId);
    } catch (err) {
      const lost = isAnswerLost(err);
      // Another folder is open again only if this one surely was not made.
      if (!again && !lost && !made) setUnanswered(null);
      else setTaken(null);
      fail(err, lost);
    } finally {
      setBusy(null);
    }
  };

  const clone = async () => {
    if (!ready || busy) return;
    if (!repository) {
      setError('Invalid repository URL', 'projects.repository.invalid');
      return;
    }
    setBusy('project');
    setError(null);
    let path = unanswered?.path;
    const again = path !== undefined;
    try {
      path ??= (await api.previewProjectFolder(deviceId, newFolder)).availablePath;
      const job = await api.cloneRunnerProject(deviceId, {
        repositoryUrl: repository.url,
        shallow,
        path,
        again,
        ...(typedName ? { name: typedName } : {}),
      });
      if (job) onCloning(deviceId);
      else onCreated(projectAt(path), deviceId);
    } catch (err) {
      const lost = isAnswerLost(err);
      // Only this refusal says that no earlier request got the folder.
      const open = again && !FOLDER_TAKEN.test(String(err));
      setUnanswered(path && (lost || open) ? { deviceId, path } : null);
      fail(err, lost);
    } finally {
      setBusy(null);
    }
  };

  // The request got through although its answer did not. One that is being repeated ends by itself.
  const arrived =
    busy === null &&
    source === 'repository' &&
    unanswered !== null &&
    imports.some(
      ({ device: owner, job }) =>
        owner.deviceId === unanswered.deviceId &&
        job.status !== 'failed' &&
        job.directory === unanswered.path &&
        job.repositoryUrl === repository?.url,
    );
  useEffect(() => {
    if (arrived) onCloning(deviceId);
  }, [arrived]);

  const submit = () => void (source === 'blank' ? createNamed() : clone());
  const devicePicker = (
    <DevicePicker
      runners={devices}
      value={deviceId}
      open={devicePickerOpen}
      // A folder being made belongs to the device it was started on.
      onOpenChange={(next) => setDevicePickerOpen(next && busy === null)}
      onSelect={(next) => {
        if (busy === null) setDeviceId(next);
      }}
    />
  );
  const nameField = (
    <>
      <label className="nara-new-project-label" htmlFor="nara-new-project-name">
        {t('projects.namePlaceholder')}
      </label>
      <input
        ref={nameRef}
        id="nara-new-project-name"
        className="nara-input nara-new-project-name"
        value={name}
        // Room for a repository address, which moves on to its own field.
        maxLength={source === 'blank' ? 4096 : 80}
        autoComplete="off"
        disabled={busy !== null}
        placeholder={source === 'folder' ? picked?.basename : repository?.name}
        onChange={(e) => (source === 'folder' ? setName(e.target.value) : changeName(e.target.value))}
        onKeyDown={(e) => {
          if (isImeComposing(e) || e.key !== 'Enter') return;
          e.preventDefault();
          if (source === 'folder') void createProject();
          else if (!taken) submit();
        }}
      />
    </>
  );

  return (
    <ActionModal
      title={t('projects.new')}
      titleId="nara-new-project-title"
      className="nara-new-project-modal"
      onClose={onClose}
      onEscape={() => {
        if (busy) return;
        if (devicePickerOpen) setDevicePickerOpen(false);
        else if (taken) setTaken(null);
        else if (source === 'folder' && step === 'name') setStep('folder');
        else onClose();
      }}
      closeLabel={t('newThread.close')}
      closeDisabled={busy !== null}
      initialFocusRef={pathRef}
      footerClassName={taken ? 'is-wrapping' : undefined}
      footer={
        taken ? (
          <>
            {taken.existing === 'directory' && (
              <button
                type="button"
                className="nara-btn-secondary"
                disabled={busy !== null}
                onClick={() => void createNamed({ path: taken.requestedPath, exists: true })}
              >
                {t('projects.useExistingFolder')}
              </button>
            )}
            <button
              type="button"
              className="nara-btn-primary"
              disabled={busy !== null}
              onClick={() => void createNamed({ path: taken.availablePath, exists: false })}
            >
              {busy === 'project' && <span className="nara-working-light" aria-hidden="true" />}
              {t('projects.createNamedFolder', { name: folderOf(taken.availablePath) })}
            </button>
          </>
        ) : source !== 'folder' ? (
          <>
            <button type="button" className="nara-btn-ghost" disabled={busy !== null} onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nara-btn-primary"
              disabled={!ready || busy !== null}
              onClick={submit}
            >
              {busy === 'project' && <span className="nara-working-light" aria-hidden="true" />}
              {t('projects.create')}
            </button>
          </>
        ) : step === 'folder' ? (
          <>
            <button type="button" className="nara-btn-ghost" disabled={busy !== null} onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nara-btn-primary"
              disabled={!chosen || busy !== null}
              onClick={() => setStep('name')}
            >
              {t('projects.next')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="nara-btn-ghost"
              disabled={busy !== null}
              onClick={() => setStep('folder')}
            >
              {t('projects.back')}
            </button>
            <button
              type="button"
              className="nara-btn-primary"
              disabled={!chosen || busy !== null}
              onClick={() => void createProject()}
            >
              {busy === 'project' && <span className="nara-working-light" aria-hidden="true" />}
              {t('projects.add', { folder: name.trim() || picked?.basename || '~' })}
            </button>
          </>
        )
      }
    >
      {devices.length > 0 && !(source === 'folder' && step === 'name') && (
        <fieldset className="nara-new-project-source" disabled={busy !== null}>
          <Segmented
            label={t('projects.source')}
            value={source}
            options={SOURCES.map((value) => ({ value, label: t(`projects.source.${value}`) }))}
            onChange={(next) => {
              startOver();
              setSource(next);
            }}
          />
        </fieldset>
      )}
      {devices.length === 0 ? (
        <div className="nara-action-modal-empty">{t('threads.noOnlineDevices')}</div>
      ) : source !== 'folder' ? (
        <>
          <div className="nara-new-project-chosen">
            {devicePicker}
            {newFolder && supported && (
              <span className="nara-meta-chip nara-meta-project">
                <FolderClosed size={12} style={{ flexShrink: 0 }} />
                <span className="nara-new-project-chosen-path">
                  <bdi>{newLocation}</bdi>
                </span>
              </span>
            )}
          </div>
          {!supported ? (
            <ProjectError message={PROJECT_DEVICE_OUTDATED} />
          ) : (
            <>
              {source === 'repository' && (
                <>
                  <label className="nara-new-project-label" htmlFor="nara-new-project-repository">
                    {t('projects.repository')}
                  </label>
                  <input
                    ref={addressRef}
                    id="nara-new-project-repository"
                    className="nara-input nara-new-project-name"
                    value={address}
                    maxLength={4096}
                    type="url"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={busy !== null}
                    placeholder="https://github.com/owner/repo"
                    onChange={(e) => changeAddress(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposing(e) || e.key !== 'Enter') return;
                      e.preventDefault();
                      submit();
                    }}
                  />
                  {secretRemoved && (
                    <p className="nara-project-directories-hint" role="status">
                      {t('projects.repository.secretRemoved')}
                    </p>
                  )}
                </>
              )}
              {nameField}
              {source === 'repository' && (
                <label className="nara-action-modal-check" title={t('projects.clone.shallowHint')}>
                  <input
                    type="checkbox"
                    checked={shallow}
                    disabled={busy !== null}
                    onChange={(e) => setShallow(e.target.checked)}
                  />
                  <span className={`nara-checkbox-box ${shallow ? 'checked' : ''}`} aria-hidden="true">
                    {shallow && <Check size={12} strokeWidth={2.75} />}
                  </span>
                  <span>{t('projects.clone.shallow')}</span>
                </label>
              )}
              {taken && (
                <div className="nara-action-modal-warn" role="alert">
                  <span>
                    {t(taken.existing === 'directory' ? 'projects.folderExists' : 'projects.pathOccupied')}{' '}
                    <bdi>{taken.requestedPath}</bdi>
                  </span>
                </div>
              )}
            </>
          )}
        </>
      ) : step === 'folder' ? (
        <FolderPathField
          browser={browser}
          idPrefix="nara-new-project"
          leading={devicePicker}
          onConfirm={() => setStep('name')}
        />
      ) : (
        <>
          <div className="nara-new-project-chosen">
            <span className="nara-meta-chip nara-meta-project" title={chosen ?? undefined}>
              <FolderClosed size={12} style={{ flexShrink: 0 }} />
              <span className="nara-new-project-chosen-path">
                <bdi>{picked?.display ?? ''}</bdi>
              </span>
            </span>
            {device && (
              <span className="nara-meta-chip bordered nara-meta-device">
                <span className="nara-dot online" />
                <span>{device.name}</span>
              </span>
            )}
          </div>
          {nameField}
        </>
      )}

      {error && <ProjectError {...error} />}
    </ActionModal>
  );
}
