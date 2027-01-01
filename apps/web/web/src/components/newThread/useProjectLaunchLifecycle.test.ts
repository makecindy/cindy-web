import { describe, expect, it } from 'vitest';
import type { ParkedDraftAttachment, ParkedProjectLaunchDraft } from './types';
import { joinParkedDrafts } from './useProjectLaunchLifecycle';

const draft = (over: Partial<ParkedProjectLaunchDraft>): ParkedProjectLaunchDraft => ({
  launch: { branch: null, planMode: false },
  prompt: '',
  executorId: 'dev-b',
  manualRunnerId: null,
  workingDir: '',
  modelSelection: null,
  explicitModel: false,
  permissionMode: null,
  explicitPermission: false,
  readyAttachments: [],
  pendingFiles: [],
  ...over,
});
const attachment = (id: string) => ({ id }) as unknown as ParkedDraftAttachment;

describe('joinParkedDrafts', () => {
  const moved = draft({
    prompt: 'moved',
    manualRunnerId: 'dev-b',
    permissionMode: 'bypassPermissions',
    explicitPermission: true,
    readyAttachments: [attachment('moved')],
  });

  it('adds text and files to the draft a computer already has and leaves its choices alone', () => {
    const there = draft({
      launch: { branch: null, planMode: true },
      prompt: 'there',
      permissionMode: 'default',
      explicitPermission: true,
      readyAttachments: [attachment('there')],
    });
    expect(joinParkedDrafts(there, moved)).toEqual({
      ...there,
      prompt: 'there\n\nmoved',
      readyAttachments: [attachment('there'), attachment('moved')],
    });
  });

  it('takes the moved draft with its choices when there is none', () => {
    expect(joinParkedDrafts(undefined, moved)).toEqual({ ...moved, manualRunnerId: null });
  });
});
