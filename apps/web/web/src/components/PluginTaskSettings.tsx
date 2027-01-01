import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Undo2 } from 'lucide-react';
import type { PluginModelSelection, PluginTaskPreferences } from '@cindy/device-link';
import { useI18n } from '../i18n';
import { normalizeStoredPermissionMode } from '../permissionMode';
import {
  isPluginTaskPatchApplied,
  loadPluginTaskPreferences,
  savePluginTaskPreferences,
  type PluginTaskPatch,
} from '../plugins/pluginTaskSettings';
import { watchPluginChanges } from '../plugins/pluginChanges';
import { useRunnerModelCatalog } from '../useRunnerModelCatalog';
import { Failed } from './PluginAbout';
import { PluginConfirmDialog, PluginModelPickerModal } from './PluginDialogs';
import { permissionModeLabelKey } from './PermissionPicker';

const CONFIRMED_MODES = { auto: 'plugins.task.autoConfirm', bypassPermissions: 'plugins.task.fullConfirm' } as const;

/** The model and permissions of the tasks that a plugin creates. */
export function PluginTaskSettings({ deviceId, pluginId }: { deviceId: string; pluginId: string }) {
  const { t, locale } = useI18n();
  const [preferences, setPreferences] = useState<PluginTaskPreferences | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [saving, setSaving] = useState<'model' | 'permission' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState<{
    mode: keyof typeof CONFIRMED_MODES;
    /** Null goes back to the default. */
    save: string | null;
  } | null>(null);
  const currentRef = useRef({});

  const read = useCallback(async () => {
    const run = (currentRef.current = {});
    setReadFailed(false);
    try {
      const next = await loadPluginTaskPreferences(deviceId, pluginId, { locale });
      if (run !== currentRef.current) return null;
      setPreferences(next);
      return next;
    } catch {
      if (run !== currentRef.current) return null;
      // What was shown may no longer be true, for instance when the answer to a change got lost.
      setPreferences(null);
      setPicking(false);
      setError(null);
      setReadFailed(true);
      return null;
    }
  }, [deviceId, locale, pluginId]);
  useEffect(() => {
    void read();
    return () => {
      currentRef.current = {};
    };
  }, [read]);

  const idle = saving === null && !picking && confirming === null;
  const idleRef = useRef(idle);
  idleRef.current = idle;
  const shownRef = useRef(preferences);
  shownRef.current = preferences;
  const outdatedRef = useRef(false);
  /** Reads again without a trace. What the user is choosing from does not change meanwhile. */
  const refresh = useCallback(async () => {
    outdatedRef.current = !idleRef.current;
    if (outdatedRef.current) return;
    const run = (currentRef.current = {});
    const next = await loadPluginTaskPreferences(deviceId, pluginId, { locale }).catch(() => null);
    if (run !== currentRef.current) return;
    outdatedRef.current = !idleRef.current;
    if (!next) {
      // It may have replaced the first read.
      if (!shownRef.current) setReadFailed(true);
      return;
    }
    if (outdatedRef.current) return;
    setPreferences(next);
    setReadFailed(false);
  }, [deviceId, locale, pluginId]);
  useEffect(() => watchPluginChanges([deviceId], () => void refresh()), [deviceId, refresh]);
  useEffect(() => {
    if (idle && outdatedRef.current) void refresh();
  }, [idle, refresh]);

  const config = preferences?.config;
  const { catalog } = useRunnerModelCatalog({
    executorId: deviceId,
    enabled: Boolean(config?.model),
    pickerOpen: false,
  });

  if (readFailed) {
    return (
      <section className="nara-settings-card">
        <Failed onRetry={() => void read()}>{t('plugins.task.readFailed')}</Failed>
      </section>
    );
  }
  if (!preferences || !config) {
    return (
      <section className="nara-settings-card">
        <div className="nara-plugin-loading-row" role="status">
          <span className="nara-working-light" aria-hidden="true" />
          <span>{t('plugins.loading')}</span>
        </div>
      </section>
    );
  }

  const save = async (field: 'model' | 'permission', patch: PluginTaskPatch) => {
    if (saving) return;
    const run = (currentRef.current = {});
    setSaving(field);
    setError(null);
    try {
      const next = await savePluginTaskPreferences(deviceId, pluginId, preferences.revision, patch, { locale });
      if (run !== currentRef.current) return;
      setPreferences(next);
      setPicking(false);
    } catch (failure) {
      if (run !== currentRef.current) return;
      // Someone else may have changed them, or the answer got lost after the computer saved.
      const actual = await read();
      if (actual && isPluginTaskPatchApplied(actual, patch)) {
        setPicking(false);
      } else if (actual) {
        const unavailable = String(failure).includes('PLUGIN_MODEL_UNAVAILABLE');
        setError(t(unavailable ? 'plugins.modelPicker.rejected' : 'plugins.task.saveFailed'));
      }
    }
    setSaving(null);
  };

  const pickModel = (route: PluginModelSelection | null) => {
    if (!route) return setPicking(false);
    const { agentDeviceId, effort, ...picked } = route;
    void save('model', {
      model: {
        ...picked,
        ...(effort ? { effort } : {}),
        ...(preferences.remoteRoutes ? { agentDeviceId: agentDeviceId ?? null } : {}),
      },
    });
  };
  const pickPermission = (mode: string) => {
    const permissionMode = mode || null;
    const effective = normalizeStoredPermissionMode(mode || preferences.defaultPermissionMode);
    if (effective === 'auto' || effective === 'bypassPermissions') setConfirming({ mode: effective, save: permissionMode });
    else void save('permission', { permissionMode });
  };

  const modeLabel = (mode: string) => {
    const known = normalizeStoredPermissionMode(mode);
    return known && t(permissionModeLabelKey(known));
  };
  const mode = config.permissionMode ?? '';
  const modes = preferences.permissionModes.filter(modeLabel);
  const defaultLabel = modeLabel(preferences.defaultPermissionMode);
  const item = catalog.allItems.find(
    (candidate) =>
      candidate.providerId === config.providerId &&
      (candidate.agentDeviceId ?? null) === (config.agentDeviceId ?? null) &&
      (candidate.modelId === config.model ||
        candidate.harnesses.some((harness) => harness.wireModelId === config.model)),
  );
  const modelName = config.model && (item?.displayName ?? config.model);
  const initial =
    config.agentKind && config.model && config.providerId
      ? {
          agentKind: config.agentKind,
          model: config.model,
          providerId: config.providerId,
          effort: config.effort ?? '',
          fastMode: config.fastMode ?? false,
          ...(config.agentDeviceId ? { agentDeviceId: config.agentDeviceId } : {}),
          ...(config.modelGroup ? { modelGroup: config.modelGroup } : {}),
        }
      : undefined;

  return (
    <section className="nara-settings-card" data-testid="nara-plugin-task-settings">
      <div className="nara-settings-row">
        <div className="nara-shortcut-info">
          <div className="nara-shortcut-label">{t('plugins.task.model')}</div>
          <div className="nara-shortcut-desc">
            {t(config.agentDeviceId ? 'plugins.task.remoteHint' : 'plugins.task.hint')}
          </div>
        </div>
        <div className="nara-plugin-task-choice">
          {saving === 'model' && <span className="nara-working-light" aria-hidden="true" />}
          {modelName && (
            <button
              type="button"
              className="nara-icon-btn"
              title={t('plugins.task.followDefault')}
              aria-label={t('plugins.task.followDefault')}
              disabled={saving !== null}
              onClick={() => void save('model', { model: null })}
            >
              <Undo2 size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="nara-btn-secondary"
            aria-haspopup="dialog"
            aria-label={`${t('plugins.task.model')}: ${modelName ?? t('plugins.task.followDefault')}`}
            disabled={saving !== null}
            onClick={() => {
              setError(null);
              setPicking(true);
            }}
          >
            <span>
              {!modelName
                ? t('plugins.task.followDefault')
                : config.modelGroup
                  ? `${t('plugins.task.modelGroup')} (${modelName})`
                  : modelName}
            </span>
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="nara-settings-row">
        <div className="nara-shortcut-info">
          <div className="nara-shortcut-label">{t('plugins.task.permission')}</div>
        </div>
        <div className="nara-plugin-task-choice">
          {saving === 'permission' && <span className="nara-working-light" aria-hidden="true" />}
          <select
            className="nara-settings-select"
            aria-label={t('plugins.task.permission')}
            value={mode}
            disabled={saving !== null}
            onChange={(event) => pickPermission(event.target.value)}
          >
            <option value="">
              {t('plugins.task.followDefault')}
              {defaultLabel && ` (${defaultLabel})`}
            </option>
            {/* A mode that this page cannot explain, or that the computer no longer offers, is shown but not offered. */}
            {mode && !modes.includes(mode) && (
              <option value={mode} disabled>
                {modeLabel(mode) ?? t('plugins.task.otherMode')}
              </option>
            )}
            {modes.map((option) => (
              <option key={option} value={option}>
                {modeLabel(option)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error && !picking && (
        <div className="nara-plugin-dialog-error" role="alert">
          {error}
        </div>
      )}

      {picking && (
        <PluginModelPickerModal
          deviceId={deviceId}
          request={{
            requestId: pluginId,
            ghostId: pluginId,
            ghostName: '',
            expiresAt: 0,
            allowRemote: preferences.remoteRoutes === true,
            initial,
          }}
          busy={saving !== null}
          error={error}
          onSubmit={pickModel}
        />
      )}
      {confirming && (
        <PluginConfirmDialog
          confirm={{
            id: confirming.mode,
            title: t(permissionModeLabelKey(confirming.mode)),
            body: t(CONFIRMED_MODES[confirming.mode]),
            danger: confirming.mode === 'bypassPermissions',
          }}
          onDecision={(accepted) => {
            setConfirming(null);
            if (accepted) void save('permission', { permissionMode: confirming.save });
          }}
        />
      )}
    </section>
  );
}
