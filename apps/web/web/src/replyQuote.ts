import {
  chatReplyQuoteExcerpt,
  readChatReplyQuote,
  type ChatReplyQuote,
} from '@cindy/maker-shared/chat-reply-quote';
import { asRecord } from './record';

export type { ChatReplyQuote };

export const replyQuoteOf = (
  clientId: string,
  role: ChatReplyQuote['role'],
  text: string,
): ChatReplyQuote => ({ clientId, role, excerpt: chatReplyQuoteExcerpt(text) });

/** Reads the quote out of the stored content of a user message. */
export function readContentQuote(content: unknown): ChatReplyQuote | null {
  if (typeof content !== 'string') return readChatReplyQuote(asRecord(content)?.replyQuote);
  if (!content.startsWith('{') || !content.includes('"replyQuote"')) return null;
  try {
    return readChatReplyQuote(asRecord(JSON.parse(content))?.replyQuote);
  } catch {
    return null;
  }
}
