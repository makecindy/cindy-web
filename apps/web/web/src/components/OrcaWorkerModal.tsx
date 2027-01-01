import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Folder,
  FolderClosed,
  FolderSearch,
  MessageCircle,
  Plus,
  Users,
  X,
} from 'lucide-react';
import {
  createWorkerLabel,
  normalizeOrcaWorkerLabel,
  normalizeOrcaWorkerRole,
  ORCA_PREDEFINED_WORKER_ROLES,
  orcaWorkerTaskAfterRoleChange,
  resolveOrcaWorkerRoleName,
  type OrcaRemoteWorkerDefault,
  type OrcaTeamWorker,
} from '@cindy/maker-shared/orca-team';
import {
  effectiveSubscriptionAccountKeys,
  isLocalOnlyProviderForAgent,
  isSubscriptionDirectModel,
  type Provider,
} from '@cindy/model-providers';
import { isTeammateProjectPath } from '@cindy/maker-shared/teammate-project';
import { isOrcaWorkerPrefsWindowUnavailable, type OrcaWorkerRoleEntry } from '@cindy/device-link';
import { api } from '../api';
import { formatEffortLabel } from '../effortLabel';
import { useI18n } from '../i18n';
import { listedModelCatalog } from '../modelPicker';
import { orcaWorkerErrorKey } from '../orcaWorkerCreation';
import { orcaWorkerRoleName } from '../orcaWorkerName';
import {
  BUILTIN_ORCA_ROLE_ENTRIES,
  orcaRoleRoute,
  rememberOrcaRole,
  useOrcaWorkerRoles,
  type OrcaRoleRoute,
} from '../orcaWorkerRoles';
import { useModelGroups } from '../useModelGroups';
import { useRunnerModelCatalog } from '../useRunnerModelCatalog';
import {
  ORCA_WORKER_DIRECTORY_REFUSAL_KEYS,
  orcaWorkerDirectoryFields,
  readOrcaWorkerDirectoryRefusal,
  type OrcaWorkerDirectoryChoice,
  type OrcaWorkerDirectoryFields,
} from '../orcaWorkerProject';
import { ActionModal } from './ActionModal';
import { FolderPathField, useFolderPathBrowser } from './FolderPathField';
import { OrcaWorkerConfirm, OrcaWorkerPermissionSelect, useOrcaWorkerPermission } from './OrcaWorkerPermission';
import { Spinner } from './Spinner';
import type {
  OrcaCreateWorkerOptions,
  OrcaEnableTeamOptions,
  OrcaExecutionDeviceOption,
  OrcaUpdateWorkerOptions,
  OrcaWorkerProjectContext,
  OrcaWorkerProjectSupport,
  RunnerDevice,
  UnifiedThread,
} from '../types';

export type OrcaWorkerModalMode =
  | { kind: 'start'; leadThreadId: string }
  | { kind: 'create'; leadThreadId: string }
  | { kind: 'edit'; leadThreadId: string; worker: OrcaTeamWorker };

type WorkerModalAgent = 'claude-code' | 'codex' | 'pi' | 'acp';
/** The model picker's entry for what the role was last given. */
const ROLE_MODEL = 'role';
const MODEL_GROUP_PREFIX = 'group|';

function defaultAgentForLead(leadThread: UnifiedThread): WorkerModalAgent {
  if (leadThread.agentKind === 'codex') return 'codex';
  if (leadThread.agentKind === 'pi') return 'pi';
  if (leadThread.agentKind === 'acp') return 'acp';
  return 'claude-code';
}

export function isRunnerReachable(runners: readonly RunnerDevice[], deviceId: string): boolean {
  return runners.some((runner) => runner.deviceId === deviceId && runner.online && runner.remoteControlEnabled);
}

function pathBasename(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

function agentDisplayName(agent: WorkerModalAgent): string {
  if (agent === 'codex') return 'Codex';
  if (agent === 'pi') return 'Pi';
  if (agent === 'acp') return 'Plugin Engine';
  return 'Claude Code';
}

export function OrcaWorkerModal({
  mode,
  leadThread,
  existingWorkers,
  runners,
  onClose,
  onStartCollab,
  onCreateWorker,
  onUpdateWorker,
}: {
  mode: OrcaWorkerModalMode;
  leadThread: UnifiedThread;
  existingWorkers: readonly OrcaTeamWorker[];
  runners: readonly RunnerDevice[];
  onClose: () => void;
  onStartCollab: (leadThreadId: string, options: OrcaEnableTeamOptions) => Promise<void>;
  onCreateWorker: (leadThreadId: string, options: OrcaCreateWorkerOptions) => Promise<void>;
  onUpdateWorker: (
    leadThreadId: string,
    workerId: string,
    patch: OrcaUpdateWorkerOptions,
  ) => Promise<void>;
}) {
  const { t } = useI18n();
  const isEdit = mode.kind === 'edit';
  const isStart = mode.kind === 'start';
  const isSshLead = Boolean(leadThread.remoteHostId?.trim());

  const [savedRoleName] = useState(() => (isEdit ? orcaWorkerRoleName(mode.worker.role, t) : null));
  const [role, setRole] = useState<string>(() => savedRoleName ?? ORCA_PREDEFINED_WORKER_ROLES[0]);
  const [customRoleOpen, setCustomRoleOpen] = useState(false);
  const [customRoleInput, setCustomRoleInput] = useState('');
  const [labelInput, setLabelInput] = useState<string>(() =>
    isEdit ? (mode.worker.label ?? '') : '',
  );
  const [task, setTask] = useState('');
  const [modelKeys, setModelKeys] = useState<Record<string, string>>({});
  const [remoteDefault, setRemoteDefault] = useState<OrcaRemoteWorkerDefault>();
  const [executionDeviceId, setExecutionDeviceId] = useState<string>(leadThread.executorId);
  const [executionDevices, setExecutionDevices] = useState<OrcaExecutionDeviceOption[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const errorText = (error: unknown): string => {
    const key = orcaWorkerErrorKey(error);
    return key ? t(key) : error instanceof Error ? error.message : String(error);
  };
  const [step, setStep] = useState<'main' | 'directory' | 'folder'>('main');
  const [modelGroupsSupported, setModelGroupsSupported] = useState<boolean | null>(null);
  const [projectSupport, setProjectSupport] = useState<OrcaWorkerProjectSupport | null>(null);
  const [projectContext, setProjectContext] = useState<OrcaWorkerProjectContext | null>(null);
  const [dirChoice, setDirChoice] = useState<OrcaWorkerDirectoryChoice | null>(null);
  const [projectLookupPending, setProjectLookupPending] = useState(() => !isEdit && !isSshLead);

  const taskInputRef = useRef<HTMLTextAreaElement | null>(null);
  const roleInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dirChipRef = useRef<HTMLButtonElement | null>(null);
  const dirListRef = useRef<HTMLDivElement | null>(null);
  const previousStepRef = useRef(step);

  const leadUnreachable = !isRunnerReachable(runners, leadThread.executorId);
  const savedRoles = useOrcaWorkerRoles(leadThread.executorId, !isEdit && !leadUnreachable);
  const roleEntries = savedRoles.roles ?? BUILTIN_ORCA_ROLE_ENTRIES;
  /** What the shown role brought along when it was shown. A later answer of the computer changes nothing here. */
  const [shownRole, setShownRole] = useState<{ entry?: OrcaWorkerRoleEntry; by: 'open' | 'pick' | 'removal' }>({
    by: 'open',
  });
  const roleEntry = shownRole.entry;
  const roleListed = roleEntries.some((entry) => entry.role === role);
  const [removingRole, setRemovingRole] = useState<{ role: string; sent: boolean } | null>(null);
  const touchedRef = useRef(false);
  const permission = useOrcaWorkerPermission({
    executorId: leadThread.executorId,
    leadPermissionMode: leadThread.permissionMode,
    // Nobody picked the role that follows a removed one, so its permission is not taken over.
    role: {
      permission: shownRole.by === 'removal' ? undefined : roleEntry?.permission,
      picked: shownRole.by === 'pick',
    },
    enabled: !isEdit && !isSshLead && !leadUnreachable,
  });

  const sending = submitting || permission.restoring || removingRole?.sent === true;

  const showRole = (next: string | null, by: 'open' | 'pick' | 'removal') => {
    const nextEntry = roleEntries.find((entry) => entry.role === next);
    setShownRole({ entry: nextEntry, by });
    setTask((current) => orcaWorkerTaskAfterRoleChange(current, roleEntry?.task ?? '', nextEntry?.task ?? ''));
    setCustomRoleOpen(next === null);
    setCustomRoleInput('');
    if (next !== null) setRole(next);
    if (!isSshLead && (remoteExecId ? orcaRoleRoute(nextEntry) : usableRoute(nextEntry))) {
      setModelKeys(({ [leadThread.executorId]: _picked, ...others }) => others);
    }
  };
  const pickRole = (next: string | null) => {
    touchedRef.current = true;
    if (next === null ? customRoleOpen : !customRoleOpen && next === role) return;
    if (permission.takesRolePermission && roleEntries.find((entry) => entry.role === next)?.permission) {
      permission.setChoice(null);
    }
    showRole(next, 'pick');
  };
  const showRoleRef = useRef(showRole);
  showRoleRef.current = showRole;
  const rolesKnown = savedRoles.roles !== null;
  useEffect(() => {
    if (rolesKnown && !touchedRef.current) showRoleRef.current(roleEntries[0]?.role ?? null, 'open');
    // Only the first answer fills the form; a later one must not change what is shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rolesKnown]);

  const removeRole = async (target: string) => {
    setRemovingRole({ role: target, sent: true });
    setErrorMsg(null);
    try {
      if (!(await savedRoles.forget(target))) return;
      if (target === role) showRole(roleEntries.find((entry) => entry.role !== target)?.role ?? null, 'removal');
      taskInputRef.current?.focus();
    } catch (error) {
      setErrorMsg(
        t(isOrcaWorkerPrefsWindowUnavailable(error) ? 'orca.role.removeNoWindow' : 'orca.role.removeFailed'),
      );
    }
    setRemovingRole(null);
  };

  useEffect(() => {
    if (isEdit || isSshLead) {
      setProjectLookupPending(false);
      return;
    }
    if (leadUnreachable) return;
    let cancelled = false;
    setProjectLookupPending(true);
    void api
      .readOrcaWorkerProjectSupport(leadThread.executorId)
      .then(async (support) => {
        if (cancelled) return;
        setModelGroupsSupported(support.modelGroup === true);
        if (!support.project) return;
        const context = await api.getOrcaWorkerProjectContext(mode.leadThreadId);
        if (cancelled) return;
        setProjectSupport(support);
        setProjectContext(context);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setProjectLookupPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isEdit, isSshLead, leadThread.executorId, mode.leadThreadId, leadUnreachable]);

  const reachableDeviceIds = JSON.stringify(runners.filter((runner) => runner.online && runner.remoteControlEnabled)
    .map((runner) => runner.deviceId).sort());
  useEffect(() => {
    if (isEdit || isSshLead || leadUnreachable) {
      setExecutionDevices([]);
      setRemoteDefault(undefined);
      return;
    }
    let cancelled = false;
    void Promise.all([
      api.listOrcaExecutionDevices(leadThread.executorId),
      api.getOrcaCollaborationSettings(leadThread.executorId).catch(() => undefined),
    ])
      .then(([devices, settings]) => {
        if (cancelled) return;
        setRemoteDefault(settings?.remoteWorkerModel);
        setExecutionDevices(devices.filter((d) => d.supported && d.deviceId !== leadThread.executorId));
      })
      .catch(() => {
        if (!cancelled) setExecutionDevices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isEdit, isSshLead, leadThread.executorId, leadUnreachable, reachableDeviceIds]);

  const targetExecutorId = isEdit ? leadThread.executorId : executionDeviceId || leadThread.executorId;
  const remoteExecId =
    !isSshLead && executionDeviceId && executionDeviceId !== leadThread.executorId
      ? executionDeviceId
      : undefined;
  const selectedDevice = executionDevices.find((device) => device.deviceId === remoteExecId);
  const executionUnreachable =
    !isEdit && (leadUnreachable || !isRunnerReachable(runners, targetExecutorId) || Boolean(remoteExecId && !selectedDevice));
  const { groups: modelGroups, asking: askingGroups } = useModelGroups(
    modelGroupsSupported && !executionUnreachable && (!remoteExecId || selectedDevice?.supportsModelGroup === true)
      ? targetExecutorId
      : null,
  );
  /** A group that is gone, or that the computer cannot use, leaves at most the model that was saved with it. */
  const usableRoute = (entry: OrcaWorkerRoleEntry | undefined) => {
    const groupId = orcaRoleRoute(entry)?.modelGroup;
    const groupGone = modelGroups !== null && !modelGroups.some((group) => group.id === groupId);
    return orcaRoleRoute(entry, { modelGroups: modelGroupsSupported !== false && !groupGone });
  };
  const roleRoute = isSshLead || remoteExecId ? null : usableRoute(roleEntry);
  const roleGroupName =
    modelGroups?.find((group) => group.id === roleRoute?.modelGroup)?.name ?? t('orca.modal.modelGroups');
  const pickedModelKey = modelKeys[targetExecutorId];
  const selectedModelKey =
    pickedModelKey !== undefined && (pickedModelKey !== ROLE_MODEL || roleRoute)
      ? pickedModelKey
      : roleRoute
        ? ROLE_MODEL
        : '';
  const asking =
    permission.asking || (askingGroups && selectedModelKey === ROLE_MODEL && Boolean(roleRoute?.modelGroup));
  const preset = remoteExecId ? remoteDefault : undefined;
  const defaultAgent = defaultAgentForLead(leadThread);
  const needsRemoteAcpModel = Boolean(remoteExecId && !preset && !selectedModelKey && defaultAgent === 'acp');
  const { catalog, runnerMeta } = useRunnerModelCatalog({
    executorId: targetExecutorId,
    enabled: !isEdit && Boolean(targetExecutorId) && !executionUnreachable,
    pickerOpen: !isEdit,
  });

  const leadDirectoryAvailable =
    !isEdit &&
    !isSshLead &&
    !remoteExecId &&
    !executionUnreachable &&
    projectSupport?.project === true &&
    projectContext !== null;
  const executionDirectoryAvailable = !isEdit && Boolean(remoteExecId) && !executionUnreachable;
  const directoryAvailable = leadDirectoryAvailable || executionDirectoryAvailable;
  const effectiveDirChoice: OrcaWorkerDirectoryChoice =
    dirChoice ?? (remoteExecId ? { kind: 'dialogue' } : { kind: 'lead' });
  const folderDeviceId = remoteExecId ?? leadThread.executorId;
  const folderRunner = runners.find((runner) => runner.deviceId === folderDeviceId);
  const folderBrowser = useFolderPathBrowser({
    deviceId: step === 'folder' && !executionUnreachable ? folderDeviceId : '',
    platform: folderRunner?.platform ?? null,
    inputRef: folderInputRef,
    disabled: submitting,
    allowCreate: false,
    onError: setErrorMsg,
  });
  const executionDeviceName =
    selectedDevice?.name ?? runners.find((device) => device.deviceId === remoteExecId)?.name ?? remoteExecId ?? leadThread.executorName;

  useEffect(() => {
    setDirChoice(null);
    setStep('main');
  }, [executionDeviceId]);

  useEffect(() => {
    const previous = previousStepRef.current;
    previousStepRef.current = step;
    if (previous === step) return;
    if (step === 'folder') {
      folderInputRef.current?.focus();
    } else if (step === 'directory') {
      const options = [...(dirListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];
      const target =
        (previous === 'folder'
          ? options.find((option) => option.dataset.dirKey === 'other')
          : options.find((option) => option.getAttribute('aria-selected') === 'true')) ?? options[0];
      target?.focus();
    } else {
      (dirChipRef.current ?? taskInputRef.current)?.focus();
    }
  }, [step]);

  useEffect(() => {
    if (!directoryAvailable) setStep('main');
  }, [directoryAvailable]);

  const providersById = useMemo(() => {
    const map = new Map<string, Partial<Provider> & { id: string; localOnlyForSsh?: boolean }>();
    const list = runnerMeta?.providers;
    if (!Array.isArray(list)) return map;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Partial<Provider> & { id?: unknown; localOnlyForSsh?: unknown };
      if (typeof rec.id !== 'string' || !rec.id) continue;
      map.set(rec.id, {
        ...rec,
        id: rec.id,
        localOnlyForSsh: rec.localOnlyForSsh === true,
      });
    }
    return map;
  }, [runnerMeta?.providers]);

  // Only list routes hosted on `targetExecutorId` (omit cross-computer `agentDeviceId` entries
  // that this compact selector doesn't negotiate separately), supporting both built-in & ACP.
  const modelChoices = useMemo(() => {
    const out: Array<{
      key: string;
      agent: WorkerModalAgent;
      modelId: string;
      providerId: string | null;
      label: string;
      folded: boolean;
    }> = [];
    const seen = new Set<string>();
    const localSources = catalog.sources && { base: catalog.sources.base, others: [] };
    const listedIds = new Set(
      listedModelCatalog({ ...catalog, sources: localSources }, null).allItems.map(
        (item) => item.id,
      ),
    );
    const normalRowOf = (item: (typeof catalog.allItems)[number]) =>
      item.section === 'other'
        ? item
        : catalog.allItems.find(
            (row) =>
              row.section === 'other' &&
              row.kind === item.kind &&
              !row.agentDeviceId &&
              row.providerId === item.providerId &&
              row.modelId === item.modelId,
          );
    for (const item of catalog.allItems) {
      if (item.agentDeviceId) continue;
      let workerAgent: WorkerModalAgent | null = null;
      let wireModelId = item.modelId;
      if (item.kind === 'plugin') {
        // Plugin engines are only supported on non-SSH Leads running on the Lead host directly.
        if (isSshLead || targetExecutorId !== leadThread.executorId) continue;
        workerAgent = 'acp';
        const matchedHarness =
          item.harnesses.find((h) => h.id === item.defaultHarness) ?? item.harnesses[0];
        wireModelId = matchedHarness?.wireModelId || item.modelId;
      } else {
        const harness = item.defaultHarness;
        if (harness === 'claude-code' || harness === 'codex' || harness === 'pi') {
          workerAgent = harness;
          const matchedHarness =
            item.harnesses.find((h) => h.id === harness) ?? item.harnesses[0];
          wireModelId = matchedHarness?.wireModelId || item.modelId;
        }
      }
      if (!workerAgent || !wireModelId) continue;
      if (isSshLead && workerAgent !== 'acp') {
        // SSH workers cannot route through the local proxy: exclude subscription-direct wire
        // models and providers marked/classified as local-only for SSH.
        if (isSubscriptionDirectModel(wireModelId)) continue;
        if (item.providerId) {
          const provider = providersById.get(item.providerId);
          if (
            provider &&
            (provider.localOnlyForSsh === true ||
              (provider.auth &&
                isLocalOnlyProviderForAgent(
                  provider as Pick<Provider, 'id' | 'auth' | 'routing'>,
                  workerAgent,
                )))
          ) {
            continue;
          }
        }
      }
      const key = `${workerAgent}|${wireModelId}|${item.providerId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        agent: workerAgent,
        modelId: wireModelId,
        providerId: item.providerId || null,
        label: `${item.displayName || item.modelId}${item.providerName ? ` · ${item.providerName}` : ''}`,
        folded: !listedIds.has(normalRowOf(item)?.id ?? item.id),
      });
    }
    const loginOf = (providerId: string | null) => {
      const provider = catalog.sources?.base.find((entry) => entry.id === providerId);
      const keys = provider ? effectiveSubscriptionAccountKeys(provider) : undefined;
      return keys?.length ? [...keys].sort().join(',') : '';
    };
    const routeKey = (choice: (typeof out)[number]) =>
      `${choice.agent}|${choice.modelId}|${loginOf(choice.providerId)}`;
    const listedRoutes = new Set(out.filter((choice) => !choice.folded).map(routeKey));
    return out
      .filter(
        (choice) =>
          !choice.folded ||
          choice.key === selectedModelKey ||
          !loginOf(choice.providerId) ||
          !listedRoutes.has(routeKey(choice)),
      )
      .map(({ folded: _folded, ...choice }) => choice);
  }, [
    catalog,
    isSshLead,
    providersById,
    targetExecutorId,
    leadThread.executorId,
    selectedModelKey,
  ]);

  const roleRouteKey = roleRoute?.model
    ? `${roleRoute.agent}|${roleRoute.model}|${roleRoute.providerId ?? ''}`
    : null;
  /** The option that would do the same as the one of the role. */
  const roleModelKey =
    !roleRoute || roleRoute.agentDeviceId || roleRoute.effort || roleRoute.fast
      ? null
      : !roleRoute.modelGroup
        ? roleRouteKey
        : roleRoute.model || roleRoute.routeTaskEffort
          ? null
          : `${MODEL_GROUP_PREFIX}${roleRoute.modelGroup}`;
  const listsModel = (key: string) => key !== roleModelKey || key === selectedModelKey;
  const groupChoices = (modelGroups ?? [])
    .map((group) => ({ ...group, key: `${MODEL_GROUP_PREFIX}${group.id}` }))
    .filter((group) => listsModel(group.key));
  const roleModelLabel = (route: OrcaRoleRoute): string =>
    [
      route.modelGroup && roleGroupName,
      modelChoices.find((choice) => choice.key === roleRouteKey)?.label ?? route.model,
      formatEffortLabel(route.routeTaskEffort ?? route.effort ?? '', t),
      route.fast && t(route.fast === 'ultrafast' ? 'newThread.speed.ultrafast' : 'newThread.speed.fast'),
      runners.find((runner) => runner.deviceId === route.agentDeviceId)?.name,
    ]
      .filter(Boolean)
      .join(' · ');

  const roleFromInput = (input: string) =>
    resolveOrcaWorkerRoleName(input, (preset) => orcaWorkerRoleName(preset, t));
  const effectiveRole = isEdit
    ? role.trim() === savedRoleName
      ? mode.worker.role
      : roleFromInput(role)
    : customRoleOpen
      ? roleFromInput(customRoleInput)
      : role;
  const chosenGroup = groupChoices.find((group) => group.key === selectedModelKey);
  const unresolvedModel =
    selectedModelKey !== '' &&
    selectedModelKey !== ROLE_MODEL &&
    !chosenGroup &&
    !modelChoices.some((choice) => choice.key === selectedModelKey);
  const leadProjectMissing =
    leadDirectoryAvailable &&
    effectiveDirChoice.kind === 'lead' &&
    Boolean(projectContext?.inherited.directory) &&
    projectContext?.inherited.exists === false;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);

    const validatedRole = normalizeOrcaWorkerRole(effectiveRole);
    if (!validatedRole.ok) {
      setErrorMsg(validatedRole.message);
      return;
    }

    if (isEdit) {
      const patch: OrcaUpdateWorkerOptions = {};
      if (validatedRole.value !== mode.worker.role) {
        patch.role = validatedRole.value;
      }
      const trimmedLabel = labelInput.trim();
      if (trimmedLabel && trimmedLabel !== (mode.worker.label ?? '')) {
        const validatedLabel = normalizeOrcaWorkerLabel(trimmedLabel);
        if (!validatedLabel.ok) {
          setErrorMsg(validatedLabel.message);
          return;
        }
        patch.label = validatedLabel.value;
      }
      if (!patch.role && !patch.label) {
        onClose();
        return;
      }
      setSubmitting(true);
      try {
        await onUpdateWorker(mode.leadThreadId, mode.worker.workerId, patch);
        onClose();
      } catch (err) {
        setErrorMsg(errorText(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const existingLabels = existingWorkers
      .map((w) => w.label)
      .filter((v): v is string => typeof v === 'string' && v.length > 0);
    const derivedLabel = createWorkerLabel(validatedRole.value, existingLabels);
    const chosenModel = modelChoices.find((m) => m.key === selectedModelKey) ?? null;
    if (needsRemoteAcpModel) {
      setErrorMsg(t('orca.modal.modelLabel'));
      return;
    }
    const defaultProviderId = preset?.providerId ?? (!remoteExecId && defaultAgent === 'acp' ? leadThread.providerId : undefined);
    const chosenRoute = selectedModelKey === ROLE_MODEL ? roleRoute : null;
    const effectiveAgent = chosenRoute?.agent ?? chosenModel?.agent ?? preset?.agent ?? defaultAgent;
    const { agent: _agent, fast: routeSpeed, ...routeFields } = chosenRoute ?? {};
    const modelFields = chosenRoute
      ? {
          ...routeFields,
          ...(routeSpeed && (effectiveAgent === 'acp' ? { carriedFast: routeSpeed } : { fast: routeSpeed })),
        }
      : chosenGroup
      ? { modelGroup: chosenGroup.id }
      : chosenModel
      ? { model: chosenModel.modelId, providerId: chosenModel.providerId ?? undefined, ...(!remoteExecId && { agentDeviceId: null }) }
      : {
          ...(preset && { model: preset.model, effort: preset.effort }),
          ...(defaultProviderId && { providerId: defaultProviderId }),
        };
    const trimmedTask = task.trim() || undefined;
    if (
      executionUnreachable ||
      asking ||
      sending ||
      unresolvedModel ||
      leadProjectMissing ||
      (projectLookupPending && !remoteExecId)
    ) {
      return;
    }

    touchedRef.current = true;
    setSubmitting(true);
    let dirFields: OrcaWorkerDirectoryFields = {};
    try {
      if (directoryAvailable) {
        const probesFolder = !remoteExecId && effectiveDirChoice.kind === 'folder';
        const probed = probesFolder
          ? await api.probeOrcaWorkerProject(mode.leadThreadId, effectiveDirChoice.path).catch(() => null)
          : null;
        if (probesFolder && !probed?.exists) {
          setErrorMsg(t(ORCA_WORKER_DIRECTORY_REFUSAL_KEYS.directory));
          return;
        }
        dirFields = orcaWorkerDirectoryFields(effectiveDirChoice, {
          executionDeviceId: remoteExecId,
          context: projectContext,
          probed,
        });
      }
      if (isStart) {
        await onStartCollab(mode.leadThreadId, {
          workerAgent: effectiveAgent,
          role: validatedRole.value,
          label: derivedLabel,
          ...(trimmedTask ? { delegateTask: trimmedTask } : {}),
          ...modelFields,
          ...(permission.explicit ? { workerPermissionMode: permission.explicit } : {}),
          ...(remoteExecId ? { executionDeviceId: remoteExecId } : {}),
          ...dirFields,
        });
      } else {
        await onCreateWorker(mode.leadThreadId, {
          role: validatedRole.value,
          label: derivedLabel,
          agent: effectiveAgent,
          ...(trimmedTask ? { initialTask: trimmedTask } : {}),
          ...modelFields,
          ...(permission.explicit ? { workerPermissionMode: permission.explicit } : {}),
          ...(permission.followsDefault ? { followsWorkerPermissionDefault: true as const } : {}),
          ...(remoteExecId ? { executionDeviceId: remoteExecId } : {}),
          ...dirFields,
        });
      }
      const dropModel = Boolean(roleRoute) && selectedModelKey === '';
      void savedRoles.remember(
        rememberOrcaRole({
          role: validatedRole.value,
          task: trimmedTask,
          permission: permission.explicit ?? (dropModel ? roleEntry?.permission : undefined),
          model:
            !isSshLead && !remoteExecId && chosenModel
              ? { agent: chosenModel.agent, model: chosenModel.modelId, providerId: chosenModel.providerId }
              : undefined,
          modelGroup: remoteExecId ? undefined : chosenGroup?.id,
        }),
        { dropModel },
      );
      onClose();
    } catch (err) {
      const refusal = readOrcaWorkerDirectoryRefusal(err, {
        ...dirFields,
        ...(remoteExecId ? { executionDeviceId: remoteExecId } : {}),
      });
      setErrorMsg(
        refusal
          ? t(ORCA_WORKER_DIRECTORY_REFUSAL_KEYS[refusal])
          : errorText(err),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const directoryChoiceLabel = (choice: OrcaWorkerDirectoryChoice): string =>
    choice.kind === 'lead'
      ? t('orca.workerDir.lead')
      : choice.kind === 'dialogue'
        ? t('orca.workerDir.dialogue')
        : pathBasename(choice.path);

  const pickDirectory = (choice: OrcaWorkerDirectoryChoice) => {
    setDirChoice(choice);
    setErrorMsg(null);
    setStep('main');
  };

  const chooseFolder = () => {
    const picked = folderBrowser.choice;
    if (picked) pickDirectory({ kind: 'folder', path: picked.path });
  };

  const isChosen = (choice: OrcaWorkerDirectoryChoice) =>
    choice.kind === effectiveDirChoice.kind &&
    (choice.kind !== 'folder' || (effectiveDirChoice.kind === 'folder' && effectiveDirChoice.path === choice.path));

  const directoryRows: Array<{
    key: string;
    icon: React.ReactNode;
    label: string;
    sub?: string;
    title?: string;
    selected: boolean;
    disabled?: boolean;
    onPick: () => void;
  }> = [];
  if (!remoteExecId && projectContext) {
    const inheritedPath = projectContext.inherited.baseRepo ?? projectContext.inherited.directory;
    directoryRows.push({
      key: 'lead',
      icon: <Folder size={15} aria-hidden="true" />,
      label: t('orca.workerDir.lead'),
      sub: !inheritedPath
        ? undefined
        : projectContext.inherited.exists
          ? pathBasename(inheritedPath)
          : t('orca.workerDir.missing'),
      title: inheritedPath,
      selected: isChosen({ kind: 'lead' }),
      onPick: () => pickDirectory({ kind: 'lead' }),
    });
  }
  if (remoteExecId || projectSupport?.dialogue) {
    directoryRows.push({
      key: 'dialogue',
      icon: <MessageCircle size={15} aria-hidden="true" />,
      label: t('orca.workerDir.dialogue'),
      sub: t('orca.workerDir.dialogueHint', {
        device: remoteExecId ? executionDeviceName : leadThread.executorName,
      }),
      selected: isChosen({ kind: 'dialogue' }),
      onPick: () => pickDirectory({ kind: 'dialogue' }),
    });
  }
  const leadProjectPath = projectContext
    ? projectContext.inherited.baseRepo ?? projectContext.recordedDirectory
    : null;
  const listedFolders =
    !remoteExecId && projectContext
      ? projectContext.projects.filter(
          (project) => project.path !== leadProjectPath && !isTeammateProjectPath(project.path),
        )
      : [];
  if (
    effectiveDirChoice.kind === 'folder' &&
    !listedFolders.some((project) => project.path === effectiveDirChoice.path)
  ) {
    const chosenPath = effectiveDirChoice.path;
    directoryRows.push({
      key: `folder:${chosenPath}`,
      icon: <FolderClosed size={15} aria-hidden="true" />,
      label: pathBasename(chosenPath),
      sub: chosenPath,
      title: chosenPath,
      selected: true,
      onPick: () => pickDirectory({ kind: 'folder', path: chosenPath }),
    });
  }
  for (const project of listedFolders) {
    directoryRows.push({
      key: `folder:${project.path}`,
      icon: <FolderClosed size={15} aria-hidden="true" />,
      label: project.name,
      sub: project.missing ? t('orca.workerDir.missing') : project.path,
      title: project.path,
      selected: isChosen({ kind: 'folder', path: project.path }),
      disabled: project.missing,
      onPick: () => pickDirectory({ kind: 'folder', path: project.path }),
    });
  }
  directoryRows.push({
    key: 'other',
    icon: <FolderSearch size={15} aria-hidden="true" />,
    label: t('orca.workerDir.other'),
    selected: false,
    onPick: () => {
      setErrorMsg(null);
      setStep('folder');
    },
  });

  const titleText = isEdit
    ? t('orca.action.editWorker')
    : isStart
      ? t('orca.action.start')
      : t('orca.action.addWorker');

  const submitLabel = submitting
    ? t('orca.modal.submitting')
    : isEdit
      ? t('orca.modal.submitEdit')
      : isStart
        ? t('orca.modal.submitStart')
        : t('orca.modal.submitCreate');

  return (
    <ActionModal
      title={
        <>
          <Users size={15} strokeWidth={1.85} />
          <span>{titleText}</span>
        </>
      }
      titleAs="h2"
      ariaLabel={titleText}
      className="nara-orca-modal"
      wrapBody={false}
      onClose={onClose}
      onEscape={() => {
        if (sending) return;
        if (step === 'folder') setStep('directory');
        else if (step === 'directory') setStep('main');
        else onClose();
      }}
      closeLabel={t('overlay.close')}
      closeTitle={t('overlay.close')}
      closeDisabled={sending}
      closeOnBackdrop
      initialFocusRef={isEdit ? roleInputRef : taskInputRef}
    >
      <form className="nara-orca-modal-body" onSubmit={(e) => void handleSubmit(e)}>
          {isStart && step === 'main' && <p className="nara-orca-modal-intro">{t('orca.modal.startIntro')}</p>}

          {!isEdit && step === 'directory' ? (
            <div
              ref={dirListRef}
              className="nara-orca-dir-list"
              role="listbox"
              aria-label={t('orca.workerDir.label')}
            >
              {directoryRows.map((row) => (
                <button
                  key={row.key}
                  data-dir-key={row.key}
                  type="button"
                  role="option"
                  aria-selected={row.selected}
                  className={`nara-popover-row${row.selected ? ' is-selected' : ''}`}
                  disabled={submitting || row.disabled}
                  title={row.title}
                  onClick={row.onPick}
                >
                  <span className="nara-popover-row-icon">{row.icon}</span>
                  <span className="nara-popover-row-body">
                    <span className="nara-popover-row-title">{row.label}</span>
                    {row.sub && <span className="nara-popover-row-sub">{row.sub}</span>}
                  </span>
                </button>
              ))}
            </div>
          ) : !isEdit && step === 'folder' ? (
            <FolderPathField
              browser={folderBrowser}
              idPrefix="nara-orca-worker-dir"
              onConfirm={chooseFolder}
            />
          ) : isEdit ? (
            <>
              <label className="nara-orca-field">
                <span className="nara-orca-field-label">{t('orca.modal.roleLabel')}</span>
                <input
                  ref={roleInputRef}
                  type="text"
                  className="nara-input"
                  value={role}
                  maxLength={32}
                  onChange={(e) => setRole(e.target.value)}
                  disabled={submitting}
                />
              </label>
              <label className="nara-orca-field">
                <span className="nara-orca-field-label">{t('orca.modal.labelField')}</span>
                <input
                  type="text"
                  className="nara-input"
                  value={labelInput}
                  maxLength={32}
                  onChange={(e) => setLabelInput(e.target.value)}
                  disabled={submitting}
                />
                <span className="nara-orca-field-hint">{t('orca.modal.labelHint')}</span>
              </label>
            </>
          ) : (
            <>
              <div className="nara-orca-field">
                <span className="nara-orca-field-label">{t('orca.modal.roleLabel')}</span>
                <div className="nara-orca-role-chips" role="radiogroup" aria-label={t('orca.modal.roleLabel')}>
                  {(roleListed || customRoleOpen ? roleEntries : [{ role }, ...roleEntries]).map((entry) => {
                    const active = !customRoleOpen && role === entry.role;
                    const removable = active && savedRoles.roles !== null && roleListed;
                    return (
                      <span key={entry.role} className={`nara-orca-role ${removable ? 'is-removable' : ''}`}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`nara-orca-role-chip ${active ? 'active' : ''}`}
                          onClick={() => pickRole(entry.role)}
                          disabled={sending}
                        >
                          {orcaWorkerRoleName(entry.role, t)}
                        </button>
                        {removable && (
                          <button
                            type="button"
                            className="nara-orca-role-remove"
                            onClick={() => setRemovingRole({ role: entry.role, sent: false })}
                            disabled={sending}
                            title={t('orca.role.remove')}
                            aria-label={t('orca.role.remove')}
                          >
                            {removingRole?.sent ? <Spinner size={12} /> : <X size={12} />}
                          </button>
                        )}
                      </span>
                    );
                  })}
                  {customRoleOpen ? (
                    <input
                      type="text"
                      className="nara-orca-role-custom-input"
                      value={customRoleInput}
                      maxLength={32}
                      autoFocus
                      placeholder={t('orca.role.customPlaceholder')}
                      onChange={(e) => setCustomRoleInput(e.target.value)}
                      disabled={submitting}
                    />
                  ) : (
                    <button
                      type="button"
                      className="nara-orca-role-add-chip"
                      onClick={() => pickRole(null)}
                      disabled={sending}
                      title={t('orca.role.addCustom')}
                      aria-label={t('orca.role.addCustom')}
                    >
                      <Plus size={13} />
                    </button>
                  )}
                </div>
                {removingRole && !removingRole.sent && (
                  <OrcaWorkerConfirm
                    title={t('orca.role.removeTitle', { role: orcaWorkerRoleName(removingRole.role, t) })}
                    description={t('orca.role.removeDesc')}
                    cancelLabel={t('common.cancel')}
                    confirmLabel={t('orca.role.remove')}
                    onCancel={() => setRemovingRole(null)}
                    onConfirm={() => void removeRole(removingRole.role)}
                  />
                )}
              </div>

              <div className="nara-orca-task-box">
                <textarea
                  ref={taskInputRef}
                  className="nara-orca-task-textarea"
                  rows={3}
                  value={task}
                  onChange={(e) => {
                    touchedRef.current = true;
                    setTask(e.target.value);
                  }}
                  placeholder={t('orca.modal.taskPlaceholder')}
                  disabled={submitting}
                />
                <div className="nara-orca-task-toolbar">
                  <OrcaWorkerPermissionSelect
                    permission={permission}
                    disabled={sending}
                    onError={setErrorMsg}
                  />

                  <select
                    className="nara-orca-select"
                    aria-label={t('orca.modal.modelLabel')}
                    value={selectedModelKey}
                    onChange={(e) => {
                      const key = e.target.value;
                      touchedRef.current = true;
                      setModelKeys((previous) => ({ ...previous, [targetExecutorId]: key }));
                    }}
                    disabled={sending}
                  >
                    <option value="">
                      {preset
                        ? t('orca.modal.modelDefault', { agent: [preset.model, preset.effort && t(`newThread.effort.${preset.effort}`)].filter(Boolean).join(' · ') })
                        : remoteExecId && defaultAgent === 'acp'
                        ? t('orca.modal.modelLabel')
                        : t('orca.modal.modelDefault', { agent: agentDisplayName(defaultAgent) })}
                    </option>
                    {roleRoute && <option value={ROLE_MODEL}>{roleModelLabel(roleRoute)}</option>}
                    {unresolvedModel && (
                      <option disabled value={selectedModelKey}>{t('automations.failure.modelUnavailable')}</option>
                    )}
                    {modelChoices.filter((choice) => listsModel(choice.key)).map((choice) => (
                      <option key={choice.key} value={choice.key}>
                        {choice.label}
                      </option>
                    ))}
                    {groupChoices.length > 0 && (
                      <optgroup label={t('orca.modal.modelGroups')}>
                        {groupChoices.map((choice) => (
                          <option key={choice.key} value={choice.key}>
                            {choice.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              </div>

              {!isSshLead && (executionDevices.length > 0 || remoteExecId) && (
                <label className="nara-orca-field">
                  <span className="nara-orca-field-label">{t('orca.modal.deviceLabel')}</span>
                  <select
                    className="nara-orca-select full"
                    value={executionDeviceId}
                    onChange={(e) => {
                      setExecutionDeviceId(e.target.value);
                    }}
                    disabled={submitting}
                  >
                    <option value={leadThread.executorId}>
                      {leadUnreachable
                        ? t('orca.modal.deviceUnreachable', {
                            name: t('orca.modal.deviceCurrent', { name: leadThread.executorName }),
                          })
                        : t('orca.modal.deviceCurrent', { name: leadThread.executorName })}
                    </option>
                    {remoteExecId && !selectedDevice && (
                      <option disabled value={remoteExecId}>{t('orca.modal.deviceUnreachable', { name: executionDeviceName })}</option>
                    )}
                    {executionDevices.map((device) => {
                      const reachable = isRunnerReachable(runners, device.deviceId);
                      return (
                        <option key={device.deviceId} value={device.deviceId} disabled={!reachable}>
                          {reachable ? device.name : t('orca.modal.deviceUnreachable', { name: device.name })}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}

              {directoryAvailable && (
                <div className="nara-orca-field">
                  <span className="nara-orca-field-label">{t('orca.workerDir.label')}</span>
                  <button
                    type="button"
                    ref={dirChipRef}
                    className="nara-orca-dir-chip"
                    onClick={() => {
                      setErrorMsg(null);
                      setStep('directory');
                    }}
                    disabled={submitting}
                    title={effectiveDirChoice.kind === 'folder' ? effectiveDirChoice.path : undefined}
                  >
                    {effectiveDirChoice.kind === 'dialogue' ? (
                      <MessageCircle size={14} aria-hidden="true" />
                    ) : (
                      <Folder size={14} aria-hidden="true" />
                    )}
                    <span className="nara-orca-dir-chip-label">{directoryChoiceLabel(effectiveDirChoice)}</span>
                    <ChevronRight size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </>
          )}

          {!isEdit && step === 'main' && executionUnreachable && (
            <p className="nara-orca-field-hint nara-orca-unreachable" role="status">
              {t('orca.modal.deviceUnreachable', {
                name: leadUnreachable
                  ? leadThread.executorName
                  : (executionDevices.find((device) => device.deviceId === targetExecutorId)?.name ??
                    targetExecutorId),
              })}
            </p>
          )}

          {errorMsg && (
            <div className="nara-orca-modal-error" role="alert">
              <AlertCircle size={14} />
              <span>{errorMsg}</span>
            </div>
          )}

          {!isEdit && step !== 'main' ? (
            <div className="nara-orca-modal-footer">
              <button
                type="button"
                className="nara-btn-secondary"
                onClick={() => setStep(step === 'folder' ? 'directory' : 'main')}
                disabled={submitting}
              >
                {t('projects.back')}
              </button>
              {step === 'folder' && (
                <button
                  type="button"
                  className="nara-btn-primary"
                  onClick={chooseFolder}
                  disabled={submitting || !folderBrowser.choice}
                >
                  <Check size={14} />
                  <span>{t('orca.workerDir.choose')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="nara-orca-modal-footer">
              <button
                type="button"
                className="nara-btn-secondary"
                onClick={onClose}
                disabled={sending}
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="nara-btn-primary"
                disabled={
                  sending ||
                  asking ||
                  !effectiveRole ||
                  (!isEdit && executionUnreachable) ||
                (!isEdit && projectLookupPending && !remoteExecId) ||
                (!isEdit && (unresolvedModel || leadProjectMissing)) ||
                  (!isEdit && needsRemoteAcpModel)
                }
              >
                {!isEdit && (submitting || asking || (projectLookupPending && !remoteExecId)) ? (
                  <span className="nara-working-light" aria-hidden="true" />
                ) : (
                  !submitting && <Check size={14} />
                )}
                <span>{submitLabel}</span>
              </button>
            </div>
          )}
      </form>
    </ActionModal>
  );
}
