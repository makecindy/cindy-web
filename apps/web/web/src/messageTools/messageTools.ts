import { isAnsweredAsyncQuestionClientId } from '@cindy/maker-shared/interaction';
import { isSubagentParentToolUseId } from '@cindy/maker-shared/message-render';
import { isSyntheticTriggerContent } from '@cindy/maker-shared/synthetic-trigger';
import { isSharedTaskPeer } from '@cindy/device-link';
import { createContext } from 'react';
import { readContentQuote, type ChatReplyQuote } from '../replyQuote';
import type { BuddyTopics } from '../components/thread/useBuddyTopics';
import type { ThreadFeatureTab } from '../threadTabs';
import { resolveThreadHarness } from '../threadSidebarUsage';
import type { NaraAgentCapabilitySnapshot, RawMessage, UnifiedThread } from '../types';

export interface MessageSubject {
  clientId: string | undefined;
  author: 'user' | 'other-user' | 'agent';
  text: string;
  /** Row key of a message that can be selected for sharing. */
  shareKey?: string;
  hasAttachments?: boolean;
  /** Stands for a message without text in a quote. */
  attachmentName?: string;
  queuedBatchHeadClientId?: string;
}

export interface MessageToolsValue {
  threadId: string | null;
  online: boolean;
  openTab?: (tab: ThreadFeatureTab) => void;
  canQuote: boolean;
  canRewind: boolean;
  editableClientId: string | null;
  editingClientId: string | null;
  onQuote: (text: string) => void;
  onRewind: (subject: MessageSubject) => void;
  onEdit: (clientId: string) => void;
  onSelect?: (rowKey: string) => void;
  /** Buddy chats: write an answer to one message, and find a quoted one. */
  onReply?: (subject: MessageSubject) => void;
  onOpenMessage?: (clientId: string) => void;
  buddyName?: string;
}

const nothing = () => undefined;

export const NO_MESSAGE_TOOLS: MessageToolsValue = {
  threadId: null,
  online: false,
  canQuote: false,
  canRewind: false,
  editableClientId: null,
  editingClientId: null,
  onQuote: nothing,
  onRewind: nothing,
  onEdit: nothing,
};

export const MessageToolsContext = createContext<MessageToolsValue>(NO_MESSAGE_TOOLS);

export interface MessageToolActions {
  edit?: () => void;
  quote?: () => void;
  topic?: () => void;
  rewind?: () => void;
  select?: () => void;
  reply?: () => void;
}

export function resolveMessageToolActions(
  tools: MessageToolsValue,
  subject: MessageSubject | undefined,
  topics?: Pick<BuddyTopics, 'start' | 'byMessage'> | null,
): MessageToolActions {
  if (!subject) return {};
  const { clientId } = subject;
  const own = subject.author === 'user' && Boolean(clientId);
  const reply =
    tools.onReply &&
    clientId &&
    subject.author !== 'other-user' &&
    (subject.text.trim() || subject.attachmentName);
  const followsBatch =
    Boolean(subject.queuedBatchHeadClientId) && subject.queuedBatchHeadClientId !== clientId;
  return {
    ...(own &&
    !followsBatch &&
    (subject.text.trim() || subject.hasAttachments) &&
    tools.editableClientId === clientId
      ? { edit: () => tools.onEdit(clientId!) }
      : {}),
    ...(reply ? { reply: () => tools.onReply!(subject) } : {}),
    ...(tools.canQuote && !reply && subject.text.trim() ? { quote: () => tools.onQuote(subject.text) } : {}),
    ...(topics?.start &&
    clientId &&
    subject.author !== 'other-user' &&
    (subject.text.trim() || subject.hasAttachments) &&
    !topics.byMessage.has(clientId)
      ? { topic: () => topics.start!(clientId) }
      : {}),
    ...(subject.shareKey && tools.onSelect
      ? { select: () => tools.onSelect!(subject.shareKey!) }
      : {}),
    ...(own && tools.canRewind ? { rewind: () => tools.onRewind(subject) } : {}),
  };
}

export function threadSupportsRewind(
  thread: Pick<UnifiedThread, 'executorId' | 'remoteHostId' | 'agentKind' | 'providerId'>,
  capabilities:
    | Partial<Record<'claude-code' | 'codex' | 'pi', NaraAgentCapabilitySnapshot>>
    | undefined,
): boolean {
  if (thread.remoteHostId || isSharedTaskPeer(thread.executorId)) return false;
  const harness = resolveThreadHarness(thread.agentKind, thread.providerId);
  if (harness === 'claude-code' || harness === 'codex' || harness === 'pi') {
    return capabilities?.[harness]?.rewind !== false;
  }
  return true;
}

function isEditablePrompt({ role, content, clientId, agentMeta }: RawMessage): boolean {
  if (role !== 'user' || agentMeta?.autoResume === true) return false;
  if (isAnsweredAsyncQuestionClientId(clientId) || isSyntheticTriggerContent(content)) return false;
  const parent = agentMeta?.parentToolUseId || agentMeta?.parentUuid;
  return !(typeof parent === 'string' && isSubagentParentToolUseId(parent));
}

export function lastUserMessageClientId(messages: readonly RawMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (isEditablePrompt(message)) return message.id && message.clientId ? message.clientId : null;
  }
  return null;
}

export function clientIdsFrom(messages: readonly RawMessage[], clientId: string): string[] {
  const start = messages.findIndex((message) => message.clientId === clientId);
  if (start < 0) return [clientId];
  return messages.slice(start).flatMap((message) => {
    const id = message.clientId ?? message.id;
    return typeof id === 'string' && id ? [id] : [];
  });
}

/** The quote that the first of these messages with one carries. */
export function quoteOfMessages(
  messages: readonly RawMessage[],
  clientIds: readonly string[],
): ChatReplyQuote | null {
  for (const clientId of clientIds) {
    const quote = readContentQuote(messages.find((row) => row.clientId === clientId)?.content);
    if (quote) return quote;
  }
  return null;
}

export function rewoundDraftText(text: string, batch: readonly { content: string }[]): string {
  const parts = batch.map((entry) => entry.content.trim()).filter(Boolean);
  return parts.length > 1 ? parts.join('\n\n') : text;
}
