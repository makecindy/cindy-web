import type { OutboxEntry } from '../outbox';
import { DEMO_ATTACHMENTS_SESSION_ID, shot } from './demoAttachments';

const SEEDED_KEY = 'nara_demo_outbox_seeded_v1';

export async function seedDemoOutbox(scope: string, now: number): Promise<void> {
  if (sessionStorage.getItem(SEEDED_KEY)) return;
  sessionStorage.setItem(SEEDED_KEY, '1');
  const { listOutbox, putOutboxEntry } = await import('../outbox');
  const seed = (threadId: string, entry: Partial<OutboxEntry> & Pick<OutboxEntry, 'clientId'>) => {
    if (listOutbox(scope, threadId).length > 0) return;
    putOutboxEntry(scope, threadId, {
      state: 'waiting',
      createdAt: now,
      text: '',
      attachments: [],
      deviceId: threadId.split('::')[0]!,
      reason: '',
      ...entry,
    });
  };
  seed('runner-mini::sess-tokens', {
    clientId: 'demo-outbox-waiting',
    text: 'Check the dark palette first, then list the tokens that fail contrast.',
  });
  seed('runner-studio::sess-long', {
    clientId: 'demo-outbox-failed',
    state: 'failed',
    text: 'Add a short summary at the top.',
    reason: 'Device busy',
  });
  seed(`runner-studio::${DEMO_ATTACHMENTS_SESSION_ID}`, {
    clientId: 'demo-outbox-attachments',
    state: 'failed',
    text: '再补一张截图和对应的日志。',
    reason: 'Device busy',
    attachments: [
      {
        id: 'demo-outbox-image',
        name: 'retry.svg',
        originalName: 'retry.svg',
        path: '/workspace/cindy/retry.svg',
        url: shot(1440, 900, true, '#7c6cf0'),
        ext: '.svg',
        size: 4_096,
        sha256: '',
        category: 'image',
        mimeType: 'image/svg+xml',
      },
      {
        id: 'demo-outbox-file',
        name: 'retry.log',
        originalName: 'retry.log',
        path: '/workspace/cindy/retry.log',
        ext: '.log',
        size: 18_432,
        sha256: '',
        category: 'text',
        mimeType: 'text/plain',
      },
    ],
  });
}
