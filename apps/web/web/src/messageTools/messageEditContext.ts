import { createContext } from 'react';
import type { StashedDraftAttachment } from '../composerState';
import type { ChatReplyQuote } from '../replyQuote';
import type { MessageAttachments } from './messageAttachments';

export interface MessageEditSubmission {
  clientId: string;
  text: string;
  files: readonly StashedDraftAttachment[];
  restoreFiles: boolean;
  batchClientIds: readonly string[];
}

export interface UnsentEdit {
  text: string;
  files: readonly { file: File | null; uploaded: StashedDraftAttachment['uploaded'] | null }[];
  batchClientIds?: readonly string[];
  replyQuote?: ChatReplyQuote | null;
}

export interface MessageEditValue {
  blocked: boolean;
  executorId: string;
  attachmentsOf: (clientIds: readonly string[]) => MessageAttachments;
  submit: (submission: MessageEditSubmission) => Promise<string | null>;
  cancel: () => void;
  note: (edit: UnsentEdit | null) => void;
}

export const MessageEditContext = createContext<MessageEditValue>({
  blocked: true,
  executorId: '',
  attachmentsOf: () => ({ onDevice: [], inline: [], problem: null }),
  submit: async () => null,
  cancel: () => undefined,
  note: () => undefined,
});
