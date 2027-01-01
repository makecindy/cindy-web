import type {
  BotDirectMessageThreadResult,
  BotDirectMessageThreadView,
} from '@cindy/maker-shared/botDirectMessage';
import type { RawMessage } from '../types';

const THREAD_ID = 'direct-demo-canary';
const HOUR = 60 * 60 * 1000;
let seededAt = Date.now();

function buildThread(now: number): BotDirectMessageThreadView {
  const cindy = { id: 'bot-cindy', name: 'Cindy' };
  const dash = { id: 'bot-dash', name: 'Dash' };
  const at = now - 3 * HOUR;
  const messages = [
    { from: cindy, to: dash, content: 'The release window moved to **21:00**. Can you hold tonight’s canary until then?' },
    { from: dash, to: cindy, content: 'Yes. I will start it at 20:40, so the result is in before the window opens:\n\n- 181 suites, about 12 minutes\n- bundle size check\n- smoke test on the preview' },
    { from: cindy, to: dash, content: 'Good. I will tell the team.' },
  ].map(({ from, to, content }, index) => ({
    id: `direct-demo-${index + 1}`,
    sequence: index + 1,
    senderBotId: from.id,
    senderBotName: from.name,
    recipientBotId: to.id,
    recipientBotName: to.name,
    content,
    createdAt: at + index * 90_000,
  }));
  return {
    id: THREAD_ID,
    botAId: cindy.id,
    botAName: cindy.name,
    botBId: dash.id,
    botBName: dash.name,
    status: 'closed',
    closeReason: 'message-limit',
    messageCount: messages.length,
    maxMessages: messages.length,
    createdAt: at,
    updatedAt: at + 180_000,
    closedAt: at + 180_000,
    messages,
  };
}

/** The lines the conversation left in Dash's own chat. */
export function buildDemoBuddyDirectLines(now: number): RawMessage[] {
  seededAt = now;
  const thread = buildThread(now);
  return thread.messages.slice(0, 2).map((message) => ({
    id: `bot-dm-thread:${message.id}`,
    clientId: `bot-dm-thread:${message.id}`,
    role: 'assistant',
    content: '',
    agentMeta: {
      botDirectMessage: {
        v: 1,
        threadId: thread.id,
        viewerBotId: thread.botBId,
        peerBotId: thread.botAId,
        peerBotName: thread.botAName,
        direction: message.senderBotId === thread.botBId ? 'sent' : 'received',
        sequence: message.sequence,
        preview: message.content.split('\n')[0]!.replaceAll('**', ''),
      },
    },
    createdAt: message.createdAt,
  }));
}

export function readDemoBuddyDirect(
  directId: unknown,
  viewerBotId: unknown,
): BotDirectMessageThreadResult {
  const thread = buildThread(seededAt);
  return directId === thread.id && (viewerBotId === thread.botAId || viewerBotId === thread.botBId)
    ? { ok: true, thread }
    : { ok: false, errorCode: 'NOT_FOUND', message: 'This buddy conversation was not found' };
}
