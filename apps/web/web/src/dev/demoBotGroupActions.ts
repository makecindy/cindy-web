import {
  normalizeBotGroupTopicTitle,
  type BotGroupDetail,
  type BotGroupMemberView,
  type BotGroupMessageView,
  type ChatJoinRequestItem,
} from '@cindy/maker-shared/botGroupChat';
import { chatGroupMembership } from '@cindy/maker-shared/botGroupPresentation';

export function refuseDemoGroupAction(code: string, message: string): never {
  throw Object.assign(new Error(`[IPC_ERROR] [${code}] ${message}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });
}

/** Runs one of the smaller group actions and returns whether it was one of them. */
export function runDemoGroupAction(
  detail: BotGroupDetail,
  actionId: string,
  input: Record<string, unknown>,
  roster: readonly Record<string, unknown>[] = [],
): boolean {
  if (input.expectedRevision !== undefined && input.expectedRevision !== detail.revision) {
    return refuseDemoGroupAction('INVALID_PARAMS', 'PRECONDITION_FAILED');
  }
  switch (actionId) {
    case 'update': {
      const { expectedRevision: _, disablePublicAddress, ...patch } = input;
      Object.assign(detail, patch);
      if (disablePublicAddress === true) delete detail.publicAddress;
      if (detail.revision !== undefined) detail.revision += 1;
      return true;
    }
    case 'notifications':
      detail.notificationMode = input.mode as BotGroupDetail['notificationMode'];
      return true;
    case 'set-assistant':
      detail.assistantEnabled = input.assistant === true;
      if (detail.revision !== undefined) detail.revision += 1;
      return true;
    case 'assistantDevice':
      if (!detail.assistantComputers?.some((computer) => computer.id === input.deviceId)) {
        return refuseDemoGroupAction('INVALID_PARAMS', 'DEVICE_UNAVAILABLE');
      }
      detail.assistantDeviceId = String(input.deviceId);
      detail.assistantDeviceWaits = [];
      return true;
    case 'cancelAssistantDeviceWait':
      detail.assistantDeviceWaits = detail.assistantDeviceWaits?.filter(
        (wait) => wait.executionId !== input.executionId,
      );
      return true;
    case 'add-member': {
      const bot = roster.find((item) => item.id === input.botId);
      if (!bot || detail.members.some((member) => member.botId === bot.id)) {
        return refuseDemoGroupAction('INVALID_PARAMS', 'MEMBER_UNAVAILABLE');
      }
      const own = detail.members.find((member) => member.isSelf)!;
      detail.members = [
        ...detail.members,
        {
          botId: String(bot.id),
          actorId: String(bot.id),
          actorKind: 'bot',
          name: String(bot.name),
          displayName: String(bot.name),
          avatar: String(bot.avatar ?? ''),
          avatarColor: String(bot.avatarColor ?? 'violet'),
          status: 'active',
          isOwned: true,
          ownerActorId: own.actorId,
          ownerName: own.name,
        },
      ];
      if (detail.revision !== undefined) detail.revision += 1;
      return true;
    }
    case 'remove-member': {
      const member = detail.members.find((item) => item.actorId === input.actorId);
      if (!member) return refuseDemoGroupAction('INVALID_PARAMS', 'NOT_FOUND');
      if (!member.isOwned && !chatGroupMembership(detail).manager) {
        return refuseDemoGroupAction('INVALID_PARAMS', 'PERMISSION_DENIED');
      }
      detail.members = detail.members.filter(
        (item) => item !== member && item.ownerActorId !== member.actorId,
      );
      if (detail.revision !== undefined) detail.revision += 1;
      return true;
    }
    case 'plan-edit': {
      const plan = detail.plans.find((item) => item.id === input.planId);
      const step = plan?.steps.find((item) => item.position === input.position);
      if (!plan || !step || (plan.status !== 'proposed' && plan.status !== 'waiting')) {
        return refuseDemoGroupAction('INVALID_PARAMS', 'PLAN_CLOSED');
      }
      if (input.action === 'reassign') {
        const member = detail.members.find((item) => item.botId === input.botId);
        if (member?.actorKind !== 'bot' || member.status !== 'active') {
          return refuseDemoGroupAction('INVALID_PARAMS', 'MEMBER_UNAVAILABLE');
        }
        step.botId = member.botId;
        step.botName = member.name;
      } else if (input.action === 'remove' && plan.steps.length > 1) {
        plan.steps = plan.steps
          .filter((item) => item !== step)
          .map((item, index) => ({ ...item, position: index + 1 }));
        if (detail.openPlan) detail.openPlan.stepCount = plan.steps.length;
      } else {
        return refuseDemoGroupAction('INVALID_PARAMS', 'PLAN_CLOSED');
      }
      plan.updatedAt = Date.now();
      return true;
    }
    case 'lockTopic':
    case 'renameTopic': {
      const topic = detail.messages.find((item) => item.id === input.messageId);
      if (!topic) return refuseDemoGroupAction('NOT_FOUND', 'NOT_FOUND');
      const change: Partial<BotGroupMessageView> = {};
      if (actionId === 'lockTopic') {
        if (!topic.canLock) return refuseDemoGroupAction('INVALID_PARAMS', 'TOPIC_LOCK_FORBIDDEN');
        change.locked = input.locked === true;
      } else {
        const title = normalizeBotGroupTopicTitle(String(input.title ?? ''));
        if (!topic.canRenameTopic) {
          return refuseDemoGroupAction('INVALID_PARAMS', 'TOPIC_RENAME_FORBIDDEN');
        }
        if (!title) return refuseDemoGroupAction('INVALID_PARAMS', 'TOPIC_TITLE_REQUIRED');
        change.title = title;
      }
      detail.messages = detail.messages.map((item) =>
        item === topic ? { ...item, ...change } : item,
      );
      return true;
    }
    default:
      return false;
  }
}

/** Runs an action after which the user has no use for the group, and returns whether it was one. */
export function endDemoGroup(
  detail: BotGroupDetail,
  actionId: string,
  input: Record<string, unknown>,
): boolean {
  if (!['leave', 'dissolve', 'delete', 'hide'].includes(actionId)) return false;
  if (input.expectedRevision !== undefined && input.expectedRevision !== detail.revision) {
    return refuseDemoGroupAction('INVALID_PARAMS', 'PRECONDITION_FAILED');
  }
  const { owner, canLeave, transferCandidates } = chatGroupMembership(detail);
  if (actionId === 'leave') {
    const heir = transferCandidates.some((member) => member.actorId === input.transferToActorId);
    if (!canLeave && !heir) return refuseDemoGroupAction('INVALID_PARAMS', 'LAST_OWNER');
  } else if (actionId !== 'hide' && detail.serverBacked && !owner) {
    return refuseDemoGroupAction('INVALID_PARAMS', 'PERMISSION_DENIED');
  }
  return true;
}

export function buildDemoJoinRequests(groupId: string, now: number): ChatJoinRequestItem[] {
  const request = (
    id: string,
    displayName: string,
    more: Partial<ChatJoinRequestItem>,
  ): ChatJoinRequestItem => ({
    id,
    groupId,
    status: 'pending',
    actorId: `human-${id}`,
    displayName,
    sourceKind: 'invite_link',
    createdAt: new Date(now - 3_600_000).toISOString(),
    ...more,
  });
  return [
    request('request-ines', 'Ines Moreau', {
      orgName: 'Riverside Library',
      department: 'Reading Room',
      inviterName: 'Maya Lin',
      note: 'I run the Thursday poetry evening and would love to read along.',
    }),
    request('request-tom', 'Tom Whitfield', { external: true, sourceKind: 'public_address' }),
    request('request-spam', 'Win A Free Tablet', { external: true, sourceKind: 'public_address' }),
  ];
}

/** Answers one request. An approved person becomes a member. */
export function decideDemoJoinRequest(
  detail: BotGroupDetail,
  requests: ChatJoinRequestItem[],
  input: Record<string, unknown>,
): ChatJoinRequestItem[] {
  const request = requests.find((item) => item.id === input.requestId);
  if (!request) return refuseDemoGroupAction('INVALID_PARAMS', 'SERVICE_ERROR');
  if (input.decision === 'approve') {
    const member: BotGroupMemberView = {
      botId: request.actorId,
      actorId: request.actorId,
      actorKind: 'human',
      name: request.displayName,
      displayName: request.displayName,
      role: 'member',
      isSelf: false,
      avatar: '',
      avatarColor: 'violet',
      status: 'active',
      ...(request.external ? { external: true } : {}),
    };
    detail.members = [...detail.members, member];
    if (detail.revision !== undefined) detail.revision += 1;
  }
  const left = requests.filter((item) => item !== request);
  detail.pendingJoinRequestCount = left.length;
  return left;
}
