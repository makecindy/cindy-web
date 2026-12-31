import type { MessageKey } from '../i18n';
import { rewindErrorKey, type RewindCommitOptions } from '../rewind/rewindModel';

export interface EditAndResendPorts {
  commit: (opts: RewindCommitOptions) => Promise<void>;
  onCommitted: () => void;
  resend: () => boolean;
  keepAsDraft: () => void;
}

export async function editAndResend(
  ports: EditAndResendPorts,
  restoreFiles: boolean,
  batchClientIds: readonly string[] = [],
): Promise<{ error: MessageKey | null; keptAsDraft: boolean }> {
  try {
    await ports.commit({
      requireLatestUser: true,
      ...(restoreFiles ? {} : { allowFileRestore: false as const }),
      ...(batchClientIds.length > 0 ? { confirmedBatchClientIds: [...batchClientIds] } : {}),
    });
  } catch (error) {
    return { error: rewindErrorKey(error), keptAsDraft: false };
  }
  ports.onCommitted();
  if (ports.resend()) return { error: null, keptAsDraft: false };
  ports.keepAsDraft();
  return { error: null, keptAsDraft: true };
}
