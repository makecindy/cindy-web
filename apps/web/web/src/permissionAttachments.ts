import { asRecord } from './record';
import type { InteractionRequest } from './types';

export interface PermissionAttachments {
  groupName: string;
  isExternal: boolean;
  threadTitle: string | null;
  files: { name: string; size: number }[];
  totalBytes: number;
  message: string | null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function byteCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function readPermissionAttachments(request: InteractionRequest): PermissionAttachments | null {
  const metadata = asRecord(request.metadata);
  if (metadata?.hostOwnedConfirmation !== 'task_action') return null;
  const summary = asRecord(metadata.attachmentSummary);
  const groupName = text(summary?.groupName);
  const totalBytes = byteCount(summary?.totalBytes);
  if (!summary || !groupName || totalBytes === null || typeof summary.isExternal !== 'boolean') return null;
  if (!Array.isArray(summary.files) || summary.files.length === 0) return null;
  const files: PermissionAttachments['files'] = [];
  for (const item of summary.files) {
    const file = asRecord(item);
    const name = text(file?.name);
    const size = byteCount(file?.size);
    if (!name || size === null) return null;
    files.push({ name, size });
  }
  return {
    groupName,
    isExternal: summary.isExternal,
    threadTitle: text(summary.threadTitle),
    files,
    totalBytes,
    message: text(asRecord(request.input)?.text),
  };
}
