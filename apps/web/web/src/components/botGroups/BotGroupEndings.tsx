import { useState, type ReactNode } from 'react';
import { Archive, EyeOff, LogOut, Trash2 } from 'lucide-react';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import {
  chatGroupHumanDisplayName,
  chatGroupMembership,
} from '@cindy/maker-shared/botGroupPresentation';
import { useI18n } from '../../i18n';
import type { BotGroupEnding } from '../../net/botGroups';
import { Card, SettingRow, type BotGroupSettingsStep } from './BotGroupSettingRows';

/** The ways out of a group: leave it, hand it over, or end it for everybody. */
export function BotGroupEndings({
  group,
  locked,
  step,
}: {
  group: BotGroupRemoteChatData;
  locked: boolean;
  step: BotGroupSettingsStep;
}) {
  const { t } = useI18n();
  const [heirId, setHeirId] = useState('');
  const { canLeave, owner, mustTransferToLeave, transferCandidates } = chatGroupMembership(group);
  const { name, revision } = group;
  const open = !group.dissolvedAt;
  const heir = transferCandidates.find((member) => member.actorId === heirId);

  const row = (
    ending: BotGroupEnding,
    icon: ReactNode,
    action: string,
    title: string,
    body: string,
    input?: Record<string, unknown>,
  ) => (
    <button
      key={action}
      type="button"
      className={`nara-bg-ending ${ending === 'hide' ? '' : 'is-danger'}`}
      disabled={locked}
      onClick={() => step({ kind: 'end', ending, input }, { title, body, confirmText: action })}
    >
      {icon}
      {action}
    </button>
  );

  const rows = group.serverBacked
    ? [
        open &&
          canLeave &&
          group.supportsGroupLeave &&
          row(
            'leave',
            <LogOut size={15} />,
            t('botGroup.leave.action'),
            t('botGroup.leave.action'),
            t('botGroup.leave.body'),
          ),
        open && mustTransferToLeave && group.supportsGroupLeave && (
          <SettingRow key="transfer" label={t('botGroup.transfer.title')}>
            <span className="nara-bg-settings-transfer">
              <select
                className="nara-settings-select"
                value={heir ? heirId : ''}
                aria-label={t('botGroup.transfer.label')}
                disabled={locked}
                onChange={(event) => setHeirId(event.target.value)}
              >
                <option value="">{t('botGroup.transfer.choose')}</option>
                {transferCandidates.map((member) => (
                  <option key={member.actorId} value={member.actorId}>
                    {chatGroupHumanDisplayName(member)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="nara-btn-danger"
                disabled={locked || !heir}
                onClick={() =>
                  step(
                    {
                      kind: 'end',
                      ending: 'leave',
                      input: { transferToActorId: heir!.actorId, expectedRevision: revision },
                    },
                    {
                      title: t('botGroup.transfer.title'),
                      body: t('botGroup.transfer.body', { name: chatGroupHumanDisplayName(heir!) }),
                      confirmText: t('botGroup.transfer.confirm'),
                    },
                  )
                }
              >
                {t('botGroup.transfer.confirm')}
              </button>
            </span>
          </SettingRow>
        ),
        // Without a revision the computer would leave the group instead of archiving it.
        open &&
          !group.archived &&
          owner &&
          revision !== undefined &&
          row(
            'delete',
            <Archive size={15} />,
            t('botGroup.archive.action'),
            t('botGroup.archive.title', { name }),
            t('botGroup.archive.body'),
            { expectedRevision: revision },
          ),
        open &&
          owner &&
          group.supportsDissolve &&
          revision !== undefined &&
          row(
            'dissolve',
            <Trash2 size={15} />,
            t('botGroup.dissolve.action'),
            t('botGroup.dissolve.title', { name }),
            t('botGroup.dissolve.body'),
            { expectedRevision: revision },
          ),
        group.supportsListRemoval &&
          group.supportsGroupExecution !== false &&
          row(
            'hide',
            <EyeOff size={15} />,
            t('botGroup.hide.action'),
            t('botGroup.hide.action'),
            t('botGroup.hide.body'),
          ),
      ].filter(Boolean)
    : [
        row(
          'delete',
          <Trash2 size={15} />,
          t('botGroup.delete.action'),
          t('botGroup.delete.title', { name }),
          t('botGroup.delete.body'),
        ),
      ];

  return rows.length > 0 && <Card>{rows}</Card>;
}
