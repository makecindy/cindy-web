import { describe, expect, it } from 'vitest';
import { readPermissionAttachments } from './permissionAttachments';
import type { InteractionRequest } from './types';

const summary = {
  groupName: ' Release crew ',
  isExternal: false,
  files: [{ name: 'notes.pdf', size: 2_048 }],
  totalBytes: 2_048,
};
const request = (metadata: Record<string, unknown>): InteractionRequest => ({
  kind: 'permission',
  input: { text: ' Please check ' },
  metadata,
});

describe('readPermissionAttachments', () => {
  it('reads where the files go and what they are', () => {
    expect(
      readPermissionAttachments(request({ hostOwnedConfirmation: 'task_action', attachmentSummary: summary })),
    ).toEqual({
      groupName: 'Release crew',
      isExternal: false,
      threadTitle: null,
      files: [{ name: 'notes.pdf', size: 2_048 }],
      totalBytes: 2_048,
      message: 'Please check',
    });
  });

  it('trusts only a complete summary the computer itself made', () => {
    expect(readPermissionAttachments(request({ attachmentSummary: summary }))).toBeNull();
    for (const broken of [
      null,
      { ...summary, groupName: '' },
      { ...summary, isExternal: undefined },
      { ...summary, totalBytes: -1 },
      { ...summary, files: [] },
      { ...summary, files: [...summary.files, { name: 'x' }] },
    ]) {
      expect(
        readPermissionAttachments(request({ hostOwnedConfirmation: 'task_action', attachmentSummary: broken })),
      ).toBeNull();
    }
  });
});
