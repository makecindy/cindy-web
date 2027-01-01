import {
  normalizeBotGroupTopicTitle,
  type BotGroupDetail,
  type BotGroupMessageView,
} from '@cindy/maker-shared/botGroupChat';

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
