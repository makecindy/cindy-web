import { useMemo, useState } from 'react';
import { UserMinus, UserPlus } from 'lucide-react';
import type {
  BotGroupMemberView,
  BotGroupRemoteChatData,
} from '@cindy/maker-shared/botGroupChat';
import { createBotGroupMemberSearch } from '@cindy/maker-shared/botGroupMemberSearch';
import {
  chatGroupHumanDisplayName,
  chatGroupMembership,
  sortBotGroupMembers,
} from '@cindy/maker-shared/botGroupPresentation';
import { useI18n } from '../../i18n';
import { memberId } from '../../net/buddyCreation';
import type { BuddyProfile } from '../../types';
import { BuddyAvatar } from '../BuddyAvatar';
import { HeaderMoreMenu } from '../thread/HeaderMoreMenu';
import { BotGroupListAvatar, BotGroupListName, BotGroupMemberBadges } from './BotGroupListMember';
import { Card, type BotGroupSettingsStep } from './BotGroupSettingRows';

function canRemove(group: BotGroupRemoteChatData, member: BotGroupMemberView): boolean {
  if (!group.serverBacked || !member.actorId || member.assistant || member.isSelf) return false;
  if (member.actorKind === 'bot' && member.isOwned && group.supportsOwnBotRemoval) return true;
  const { owner, manager } = chatGroupMembership(group);
  return (
    group.supportsMemberRemoval === true && manager && (owner || member.role !== 'owner')
  );
}

/**
 * Buddies of the user that are not in the group, with the id to add each of them by. Those that
 * live on another computer can be added too: the chat account knows them by the same id.
 */
function addableBuddies(
  group: BotGroupRemoteChatData,
  buddies: readonly BuddyProfile[],
  deviceId: string | null,
): Array<{ buddy: BuddyProfile; botId: string }> {
  const present = new Set(group.members.map((member) => member.botId));
  return buddies.flatMap((buddy) => {
    const botId = (deviceId && memberId(buddy, deviceId)) || buddy.botId;
    const ids = [buddy.botId, ...(buddy.memberKeys ?? []).map((key) => key.botId)];
    return botId && !ids.some((id) => id && present.has(id)) ? [{ buddy, botId }] : [];
  });
}

export function BotGroupMembers({
  group,
  buddies,
  executorId,
  hostOnline,
  locked,
  step,
}: {
  group: BotGroupRemoteChatData;
  buddies: readonly BuddyProfile[];
  executorId: string | null;
  hostOnline: boolean;
  locked: boolean;
  step: BotGroupSettingsStep;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const search = useMemo(
    () => createBotGroupMemberSearch(sortBotGroupMembers(group.members), chatGroupHumanDisplayName),
    [group.members],
  );
  const shown = search(query);
  const active = !group.archived && !group.dissolvedAt;
  const { manager } = chatGroupMembership(group);
  const canAdd = active && group.serverBacked && (group.canInviteBots ?? manager);
  const addable = canAdd ? addableBuddies(group, buddies, executorId) : [];

  const askToRemove = (member: BotGroupMemberView) => {
    const name = chatGroupHumanDisplayName(member);
    const companions = group.members.filter(
      (other) => other !== member && !other.assistant && other.ownerActorId === member.actorId,
    );
    const stops =
      member.isOwned && group.round.speakers.some((speaker) => speaker.botId === member.botId);
    const lines =
      member.actorKind === 'bot'
        ? [
            t('botGroup.members.removeBuddy', { name, group: group.name }),
            stops && t('botGroup.members.removeActive'),
          ]
        : [
            t('botGroup.members.removePerson', { name, group: group.name }),
            companions.length > 0 &&
              t('botGroup.members.removeBuddies', {
                names: companions.map(chatGroupHumanDisplayName).join(', '),
              }),
          ];
    step(
      { kind: 'remove', actorId: member.actorId!, revision: group.revision },
      {
        title: t('botGroup.members.removeTitle', { name }),
        body: lines.filter(Boolean).join(' '),
        confirmText: t('botGroup.members.remove'),
      },
    );
  };

  return (
    <>
      <div className="nara-bg-members-tools">
        <input
          type="search"
          className="nara-input"
          value={query}
          placeholder={t('botGroup.members.search')}
          aria-label={t('botGroup.members.search')}
          onChange={(event) => setQuery(event.target.value)}
        />
        {canAdd && (
          <HeaderMoreMenu
            icon={<UserPlus size={15} />}
            label={t('botGroup.members.add')}
            disabled={locked}
            items={
              addable.length > 0
                ? addable.map(({ buddy, botId }) => ({
                    id: buddy.id,
                    icon: <BuddyAvatar buddy={buddy} size={18} />,
                    label: buddy.name,
                    onSelect: () => step({ kind: 'add', botId }),
                  }))
                : [
                    {
                      id: 'none',
                      icon: null,
                      label: t('botGroup.members.allAdded'),
                      disabled: true,
                      onSelect: () => undefined,
                    },
                  ]
            }
          />
        )}
      </div>
      <Card>
        {shown.length === 0 && (
          <p className="nara-bg-settings-empty">
            {t('botGroup.members.noMatch', { query: query.trim() })}
          </p>
        )}
        <div className="nara-bg-members-page">
          {shown.map((member, index) => {
            const name = chatGroupHumanDisplayName(member);
            const remove = t('botGroup.members.removeTitle', { name });
            return (
              <div key={member.actorId ?? member.botId} className="nara-bg-member-row">
                <BotGroupListAvatar
                  member={member}
                  index={index}
                  executorId={executorId}
                  hostOnline={hostOnline}
                  size={26}
                />
                <span className="nara-bg-member-name" title={name}>
                  <BotGroupListName member={member} />
                  {member.actorKind === 'bot' &&
                    member.isOwned === false &&
                    !member.assistant &&
                    member.ownerName && (
                      <span className="nara-bg-member-full-name">{member.ownerName}</span>
                    )}
                </span>
                <BotGroupMemberBadges member={member} organizerBotId={group.organizerBotId} />
                {active && canRemove(group, member) && (
                  <button
                    type="button"
                    className="nara-icon-btn nara-bg-member-remove"
                    title={t('botGroup.members.remove')}
                    aria-label={remove}
                    disabled={locked}
                    onClick={() => askToRemove(member)}
                  >
                    <UserMinus size={15} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    </>
  );
}
