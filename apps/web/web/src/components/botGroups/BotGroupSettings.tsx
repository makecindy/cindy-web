import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Settings, UserPlus, Users } from 'lucide-react';
import {
  BOT_GROUP_NAME_MAX_CHARS,
  BOT_GROUP_SLOWMODE_PRESET_SECONDS,
  resolveBotGroupBotInvitePermission,
  resolveBotGroupMemberInvitePermission,
  type BotGroupInvitePermission,
  type BotGroupJoinVerification,
  type BotGroupRemoteChatData,
} from '@cindy/maker-shared/botGroupChat';
import { chatGroupMembership } from '@cindy/maker-shared/botGroupPresentation';
import { useI18n, type MessageKey } from '../../i18n';
import type {
  BotGroupEnding,
  BotGroupJoinDecision,
  BotGroupJoinRequest,
  BotGroupUserErrorKey,
} from '../../net/botGroups';
import type { BotGroupSettingsSection } from '../../router';
import type { BuddyProfile, RunnerDevice } from '../../types';
import type { BotGroupSettingsPatch } from '../../useBotGroupChat';
import { OverlayPanelModal, type OverlayPanelNavItem } from '../OverlayPanelModal';
import { PluginConfirmDialog, type PluginConfirmPrompt } from '../PluginDialogs';
import { useAssistantComputers } from './BotGroupComputerWait';
import { BotGroupEndings } from './BotGroupEndings';
import { BotGroupJoinRequests } from './BotGroupJoinRequests';
import { BotGroupMembers } from './BotGroupMembers';
import {
  Card,
  ChoiceRow,
  SettingRow,
  SwitchRow,
  type BotGroupSettingsAction,
  type BotGroupSettingsStep,
} from './BotGroupSettingRows';

/** Whether the user may change how this group works, and not only how it notifies them. */
export function canManageBotGroup(group: BotGroupRemoteChatData): boolean {
  if (group.archived || group.dissolvedAt || group.conversationKind === 'direct') return false;
  if (!group.serverBacked) return true;
  return (
    group.supportsSettingsManagement === true &&
    group.revision !== undefined &&
    chatGroupMembership(group).manager
  );
}

type NotificationMode = NonNullable<BotGroupRemoteChatData['notificationMode']>;

function NameRow({
  name,
  disabled,
  onSave,
}: {
  name: string;
  disabled: boolean;
  onSave: (name: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
  const text = draft?.text ?? name;
  const next = text.trim();
  const renamedElsewhere = draft !== null && draft.base !== name && next !== name;

  return (
    <SettingRow
      label={t('botGroup.settings.name')}
      hint={renamedElsewhere ? t('botGroup.settings.nameChanged', { name }) : undefined}
    >
      <form
        className="nara-bg-settings-name"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || !next || next === name) return;
          void onSave(next).then((saved) => {
            if (saved) setDraft(null);
          });
        }}
      >
        <input
          className="nara-input"
          value={text}
          maxLength={BOT_GROUP_NAME_MAX_CHARS}
          disabled={disabled}
          aria-label={t('botGroup.settings.name')}
          onChange={({ target }) =>
            setDraft((present) =>
              target.value === name ? null : { text: target.value, base: present?.base ?? name },
            )
          }
        />
        {draft !== null && next !== name && (
          <button type="submit" className="nara-btn-primary" disabled={disabled || !next}>
            {t(renamedElsewhere ? 'botGroup.settings.nameReplace' : 'common.save')}
          </button>
        )}
      </form>
    </SettingRow>
  );
}

const NOTIFICATION_MODES: readonly NotificationMode[] = ['all', 'mentions', 'none'];
const VERIFICATIONS: readonly BotGroupJoinVerification[] = [
  'open',
  'external_approval',
  'approval_required',
  'closed',
];

export function BotGroupSettings({
  group: stored,
  section,
  buddies,
  runners,
  executorId,
  fallbackName,
  writable,
  hostOnline,
  loading,
  busy,
  loadErrorKey,
  actionErrorKey,
  onUpdate,
  onNotificationMode,
  onAssistantEnabled,
  onAssistantComputer,
  onAddMember,
  onRemoveMember,
  onEnd,
  listJoinRequests,
  onDecideJoinRequest,
  onSection,
  onClose,
}: {
  group: BotGroupRemoteChatData | null;
  section: BotGroupSettingsSection;
  buddies: readonly BuddyProfile[];
  runners: readonly RunnerDevice[];
  executorId: string | null;
  fallbackName: string;
  /** False while `group` is only what this browser remembers, or another computer told. */
  writable: boolean;
  hostOnline: boolean;
  loading: boolean;
  busy: boolean;
  loadErrorKey: BotGroupUserErrorKey | null;
  actionErrorKey: BotGroupUserErrorKey | null;
  onUpdate: (patch: BotGroupSettingsPatch, expectedRevision?: number) => Promise<boolean>;
  onNotificationMode: (mode: NotificationMode) => Promise<boolean>;
  onAssistantEnabled: (on: boolean, expectedRevision?: number) => Promise<boolean>;
  onAssistantComputer: (deviceId: string) => Promise<boolean>;
  onAddMember: (botId: string) => Promise<boolean>;
  onRemoveMember: (actorId: string, expectedRevision?: number) => Promise<boolean>;
  onEnd: (ending: BotGroupEnding, input?: Record<string, unknown>) => Promise<boolean>;
  listJoinRequests: () => Promise<BotGroupJoinRequest[]>;
  onDecideJoinRequest: (requestId: string, decision: BotGroupJoinDecision) => Promise<boolean>;
  onSection: (section: BotGroupSettingsSection) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [pending, setPending] = useState<Partial<BotGroupRemoteChatData> | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState<{
    prompt: PluginConfirmPrompt;
    action: BotGroupSettingsAction;
  } | null>(null);
  const [decisions, setDecisions] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const group = stored && pending ? { ...stored, ...pending } : stored;
  const locked = !writable || busy || pending !== null;
  const computers = useAssistantComputers(group, runners);
  const computer = computers.find((item) => item.id === group?.assistantDeviceId);

  const run = async (shown: Partial<BotGroupRemoteChatData>, write: () => Promise<boolean>) => {
    if (locked) return false;
    setPending(shown);
    setFailed(false);
    const saved = await write();
    if (!mountedRef.current) return saved;
    setPending(null);
    setFailed(!saved);
    return saved;
  };
  const update = (patch: BotGroupSettingsPatch, revision = stored?.revision) => {
    const { disablePublicAddress: _, ...shown } = patch;
    return run(shown, () => onUpdate(patch, revision));
  };
  const perform = (action: BotGroupSettingsAction) => {
    switch (action.kind) {
      case 'update':
        return update(action.patch, action.revision);
      case 'add':
        return run({}, () => onAddMember(action.botId));
      case 'remove':
        return run({}, () => onRemoveMember(action.actorId, action.revision));
      case 'decide':
        return run({}, () =>
          onDecideJoinRequest(action.requestId, action.decision).finally(() =>
            setDecisions((count) => count + 1),
          ),
        );
      case 'end':
        return run({}, () => onEnd(action.ending, action.input));
    }
  };
  const step: BotGroupSettingsStep = (action, ask) => {
    if (ask) setConfirm({ prompt: { id: action.kind, danger: true, ...ask }, action });
    else void perform(action);
  };

  const slowmodeOptions = (current: number): Array<readonly [string, string]> =>
    [...new Set([...BOT_GROUP_SLOWMODE_PRESET_SECONDS, current])]
      .sort((a, b) => a - b)
      .map((seconds) => [
        String(seconds),
        seconds === 0
          ? t('botGroup.settings.slowmode.off')
          : seconds % 3600 === 0
            ? t('botGroup.settings.slowmode.hours', { count: seconds / 3600 })
            : seconds % 60 === 0
              ? t('botGroup.settings.slowmode.minutes', { count: seconds / 60 })
              : t('botGroup.settings.slowmode.seconds', { count: seconds }),
      ]);
  const slowmodeRow = (
    label: MessageKey,
    key: 'slowmodeSeconds' | 'topicPostSlowmodeSeconds',
    seconds = 0,
    hint?: MessageKey,
  ) => (
    <ChoiceRow
      label={t(label)}
      hint={hint && t(hint)}
      value={String(seconds)}
      options={slowmodeOptions(seconds)}
      disabled={locked}
      onChange={(value) => void update({ [key]: Number(value) })}
    />
  );

  const managementCards = (shown: BotGroupRemoteChatData) => {
    const topicMode = shown.chatMode === 'topic';
    const inOrg = Boolean(shown.orgName);
    const joinScope = shown.joinScope ?? 'any';
    const verification = shown.joinVerification ?? 'open';
    const scopeLocked = shown.orgPolicyLocks?.joinScope === 'org_only';
    const minimum = shown.orgPolicyLocks?.minExternalVerification;
    const verifications = VERIFICATIONS.filter((option) => {
      if (option === verification) return true;
      if (option === 'open') return !minimum || joinScope === 'org_only';
      if (option === 'external_approval') {
        return inOrg && joinScope === 'any' && minimum !== 'approval_required';
      }
      return true;
    });
    const inviteOptions = (current: BotGroupInvitePermission) =>
      (['managers_only', 'org_members', 'all_members'] as const)
        .filter((option) => option !== 'org_members' || inOrg || current === option)
        .map((option) => [option, t(`botGroup.settings.invite.${option}`)] as const);
    const memberInvites = resolveBotGroupMemberInvitePermission(shown);
    const botInvites = resolveBotGroupBotInvitePermission({
      botInvitePermission: shown.botInvitePermission,
      isOrgGroup: inOrg,
    });
    const legacyInvites = shown.supportsMemberInvites && !shown.supportsJoinControl;

    const changeTopicMode = (on: boolean) => {
      if (!on || shown.replyMode !== 'all') {
        void update({ chatMode: on ? 'topic' : 'standard' });
        return;
      }
      step(
        {
          kind: 'update',
          patch: { chatMode: 'topic', replyMode: 'mentioned' },
          revision: shown.revision,
        },
        {
          title: t('botGroup.settings.topicModeConfirmTitle'),
          body: t('botGroup.settings.topicModeConfirmBody'),
          confirmText: t('botGroup.settings.topicModeConfirm'),
          danger: false,
        },
      );
    };
    const changeJoinScope = (next: 'any' | 'org_only') => {
      const outsiders = shown.members.some(
        (member) => member.actorKind === 'human' && member.external === true,
      );
      const patch: BotGroupSettingsPatch = {
        joinScope: next,
        ...(next === 'org_only' && verification === 'external_approval'
          ? { joinVerification: 'open' as const }
          : {}),
        ...(next === 'any' &&
        minimum &&
        VERIFICATIONS.indexOf(verification) < VERIFICATIONS.indexOf(minimum)
          ? { joinVerification: minimum }
          : {}),
        ...(next === 'org_only' && shown.publicAddress ? { disablePublicAddress: true } : {}),
      };
      if (next === 'any' || (!outsiders && !shown.publicAddress)) {
        void update(patch);
        return;
      }
      step(
        { kind: 'update', patch, revision: shown.revision },
        {
          title: t('botGroup.settings.joinScope.confirmTitle'),
          body: [
            outsiders && t('botGroup.settings.joinScope.external'),
            shown.publicAddress && t('botGroup.settings.joinScope.address'),
          ]
            .filter(Boolean)
            .join(' '),
          confirmText: t('plugins.confirm.continue'),
          danger: false,
        },
      );
    };

    return (
      <>
        <Card title={t('botGroup.settings.replies')}>
          <ChoiceRow
            label={t('botGroup.settings.replyMode')}
            hint={
              shown.replyMode === 'mentioned'
                ? t('botGroup.settings.replyMode.mentionedHint')
                : topicMode
                  ? t('botGroup.settings.replyMode.topicHint')
                  : undefined
            }
            value={shown.replyMode}
            options={[
              ['mentioned', t('botGroup.settings.replyMode.mentioned')],
              ['all', t('botGroup.settings.replyMode.all')],
            ]}
            disabled={locked}
            onChange={(replyMode) => void update({ replyMode })}
          />
          {!shown.singleSpeaker && (
            <ChoiceRow
              label={t('botGroup.settings.speakingMode')}
              hint={
                shown.speakingMode === 'sequential'
                  ? t('botGroup.settings.speakingMode.sequentialHint')
                  : undefined
              }
              value={shown.speakingMode}
              options={[
                ['auto', t('botGroup.settings.speakingMode.auto')],
                ['sequential', t('botGroup.settings.speakingMode.sequential')],
              ]}
              disabled={locked}
              onChange={(speakingMode) => void update({ speakingMode })}
            />
          )}
          {shown.supportsBotReplyInThread && !topicMode && (
            <SwitchRow
              label={t('botGroup.settings.replyInThread')}
              hint={t('botGroup.settings.replyInThreadHint')}
              on={shown.botReplyInThread === true}
              disabled={locked}
              onChange={(botReplyInThread) => void update({ botReplyInThread })}
            />
          )}
          {shown.supportsAssistantManagement && (
            <SwitchRow
              label={t('botGroup.settings.assistant')}
              hint={t('botGroup.settings.assistantHint')}
              on={shown.assistantEnabled === true}
              disabled={locked}
              onChange={(assistantEnabled) =>
                void run({ assistantEnabled }, () =>
                  onAssistantEnabled(assistantEnabled, stored?.revision),
                )
              }
            />
          )}
          {shown.supportsMentionAudiences && chatGroupMembership(shown).owner && (
            <SwitchRow
              label={t('botGroup.settings.mentionAllBots')}
              hint={t('botGroup.settings.mentionAllBotsHint')}
              on={shown.allowMentionAllBots === true}
              disabled={locked}
              onChange={(allowMentionAllBots) => void update({ allowMentionAllBots })}
            />
          )}
        </Card>

        {(shown.supportsTopicMode || shown.supportsSlowmode) && (
          <Card title={t('botGroup.settings.posting')}>
            {shown.supportsTopicMode && (
              <SwitchRow
                label={t('botGroup.settings.topicMode')}
                hint={t('botGroup.settings.topicModeHint')}
                on={topicMode}
                disabled={locked}
                onChange={changeTopicMode}
              />
            )}
            {shown.supportsTopicMode && topicMode && (
              <ChoiceRow
                label={t('botGroup.settings.topicPost')}
                value={shown.topicPostPermission ?? 'all'}
                options={[
                  ['all', t('botGroup.settings.topicPost.all')],
                  ['managers', t('botGroup.settings.topicPost.managers')],
                ]}
                disabled={locked}
                onChange={(topicPostPermission) => void update({ topicPostPermission })}
              />
            )}
            {shown.supportsSlowmode && topicMode && (
              <>
                {slowmodeRow(
                  'botGroup.settings.slowmode.topicPost',
                  'topicPostSlowmodeSeconds',
                  shown.topicPostSlowmodeSeconds,
                  'botGroup.settings.slowmode.messageHint',
                )}
                {slowmodeRow(
                  'botGroup.settings.slowmode.topicReply',
                  'slowmodeSeconds',
                  shown.slowmodeSeconds,
                )}
              </>
            )}
            {shown.supportsSlowmode &&
              !topicMode &&
              slowmodeRow(
                'botGroup.settings.slowmode.message',
                'slowmodeSeconds',
                shown.slowmodeSeconds,
                'botGroup.settings.slowmode.messageHint',
              )}
          </Card>
        )}

        {(legacyInvites || shown.supportsMemberMentionAll) && (
          <Card title={t('botGroup.settings.members')}>
            {legacyInvites && (
              <SwitchRow
                label={t('botGroup.settings.memberInvites')}
                on={shown.allowMemberInvites === true}
                disabled={locked}
                onChange={(allowMemberInvites) => void update({ allowMemberInvites })}
              />
            )}
            {shown.supportsMemberMentionAll && (
              <SwitchRow
                label={t('botGroup.settings.memberMentionAll')}
                on={shown.allowMemberMentionAll === true}
                disabled={locked}
                onChange={(allowMemberMentionAll) => void update({ allowMemberMentionAll })}
              />
            )}
          </Card>
        )}

        {shown.supportsJoinControl && (
          <Card title={t('botGroup.settings.joining')}>
            {inOrg && (
              <ChoiceRow
                label={t('botGroup.settings.joinScope')}
                hint={scopeLocked ? t('botGroup.settings.joinScope.locked') : undefined}
                value={joinScope}
                options={[
                  ['any', t('botGroup.settings.joinScope.any')],
                  ['org_only', t('botGroup.settings.joinScope.orgOnly')],
                ]}
                disabled={locked || scopeLocked}
                onChange={changeJoinScope}
              />
            )}
            <ChoiceRow
              label={t('botGroup.settings.verification')}
              hint={t(`botGroup.settings.verification.${verification}Hint`)}
              value={verification}
              options={verifications.map(
                (option) => [option, t(`botGroup.settings.verification.${option}`)] as const,
              )}
              disabled={locked}
              onChange={(joinVerification) => void update({ joinVerification })}
            />
            <ChoiceRow
              label={t('botGroup.settings.invite.members')}
              value={memberInvites}
              options={inviteOptions(memberInvites)}
              disabled={locked}
              onChange={(memberInvitePermission) => void update({ memberInvitePermission })}
            />
            <ChoiceRow
              label={t('botGroup.settings.invite.bots')}
              value={botInvites}
              options={inviteOptions(botInvites)}
              disabled={locked}
              onChange={(botInvitePermission) => void update({ botInvitePermission })}
            />
          </Card>
        )}
      </>
    );
  };

  const manageable = group !== null && canManageBotGroup(group);
  const answersRequests =
    manageable &&
    group.serverBacked === true &&
    group.supportsJoinControl === true &&
    group.supportsGroupExecution !== false;
  const items: OverlayPanelNavItem<BotGroupSettingsSection>[] =
    !group || group.conversationKind === 'direct'
      ? []
      : [
          { id: 'general', label: t('settings.tab.general'), icon: <Settings size={15} /> },
          { id: 'members', label: t('botGroup.members.title'), icon: <Users size={15} /> },
          ...(answersRequests
            ? [
                {
                  id: 'requests' as const,
                  label: t('botGroup.requests.title'),
                  icon: <UserPlus size={15} />,
                  badge: group.pendingJoinRequestCount,
                },
              ]
            : []),
        ];
  const active = items.find((item) => item.id === section) ?? items[0];
  const notice = group?.dissolvedAt
    ? 'botGroup.state.dissolved'
    : group?.archived
      ? 'botGroup.state.archived'
      : !hostOnline
        ? 'botGroup.state.offline'
        : failed
          ? (actionErrorKey ?? 'botGroup.error.actionFailed')
          : loadErrorKey;

  return createPortal(
    <>
      <OverlayPanelModal
        title={t('botGroup.settings.title')}
        titleIcon={
          pending ? <span className="nara-working-light" /> : <Settings size={16} />
        }
        navAriaLabel={t('botGroup.settings.title')}
        items={items}
        activeId={active?.id ?? section}
        activeTitle={active?.label ?? t('botGroup.settings.title')}
        closeLabel={t('overlay.close')}
        testId="nara-group-settings-modal"
        onSelect={(next) => {
          setFailed(false);
          onSection(next);
        }}
        onClose={onClose}
      >
        {!group || group.conversationKind === 'direct' ? (
          <div className="nara-buddy-settings-state">
            {!group && loading ? (
              <span className="nara-working-light" aria-hidden="true" />
            ) : (
              <span>{t(loadErrorKey ?? (hostOnline ? 'botGroup.error.loadFailed' : 'botGroup.state.offline'))}</span>
            )}
          </div>
        ) : (
          <div className="nara-settings-stack">
            {notice && (
              <div className="nara-buddy-settings-alert nara-bg-settings-alert" role="alert">
                <AlertCircle size={14} aria-hidden="true" />
                <span className="nara-buddy-settings-alert-text">{t(notice)}</span>
              </div>
            )}
            {active?.id === 'members' ? (
              <BotGroupMembers
                group={group}
                buddies={buddies}
                executorId={executorId}
                hostOnline={hostOnline}
                locked={locked}
                step={step}
              />
            ) : active?.id === 'requests' ? (
              <BotGroupJoinRequests
                group={stored!}
                list={listJoinRequests}
                version={decisions}
                locked={locked}
                step={step}
              />
            ) : (
              <>
                <Card>
                  {manageable ? (
                    <NameRow
                      name={stored!.name}
                      disabled={locked}
                      onSave={(name) => update({ name })}
                    />
                  ) : (
                    <SettingRow label={t('botGroup.settings.name')} className="nara-bg-settings-inline">
                      <span className="nara-bg-settings-value">{group.name || fallbackName}</span>
                    </SettingRow>
                  )}
                  {!group.dissolvedAt && group.supportsNotificationSettings && group.notificationMode && (
                    <ChoiceRow
                      label={t('botGroup.settings.notifications')}
                      hint={t(`botGroup.settings.notifications.${group.notificationMode}Hint`)}
                      value={group.notificationMode}
                      options={NOTIFICATION_MODES.map(
                        (mode) => [mode, t(`botGroup.settings.notifications.${mode}`)] as const,
                      )}
                      disabled={locked || group.archived === true}
                      onChange={(notificationMode) =>
                        void run({ notificationMode }, () => onNotificationMode(notificationMode))
                      }
                    />
                  )}
                  {!group.dissolvedAt &&
                    group.supportsGroupExecution !== false &&
                    computers.length > 0 && (
                      <ChoiceRow
                        label={t('botGroup.settings.computer')}
                        value={computer?.id ?? ''}
                        options={[
                          ...(computer
                            ? []
                            : [['', t('botGroup.settings.chooseComputer')] as const]),
                          ...computers.map((item) => [item.id, item.name] as const),
                        ]}
                        disabled={locked || group.archived === true}
                        onChange={(assistantDeviceId) => {
                          if (!assistantDeviceId) return;
                          void run({ assistantDeviceId }, () =>
                            onAssistantComputer(assistantDeviceId),
                          );
                        }}
                      />
                    )}
                </Card>
                {manageable && managementCards(group)}
                <BotGroupEndings group={group} locked={locked} step={step} />
              </>
            )}
          </div>
        )}
      </OverlayPanelModal>
      {confirm && (
        <PluginConfirmDialog
          confirm={confirm.prompt}
          onDecision={(accepted) => {
            setConfirm(null);
            if (accepted) void perform(confirm.action);
          }}
        />
      )}
    </>,
    document.body,
  );
}
