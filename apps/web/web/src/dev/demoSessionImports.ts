import type { RemoteActionInvokeRequest, RemoteResourceGetRequest } from '@cindy/device-link';
import { SESSION_IMPORT_COLLECTION } from '../sessionImportContract';

const STEP_MS = 500;
const DAY_MS = 86_400_000;

interface DemoSession {
  key: string;
  source: string;
  title: string;
  groupName: string;
  sizeBytes: number;
  archived?: boolean;
  missingDir?: boolean;
  unsupported?: boolean;
  issue?: string;
}

const session = (id: number, source: string, title: string, groupName: string, more: Partial<DemoSession> = {}) => ({
  key: `${source}:demo-${id}`,
  source,
  title,
  groupName,
  sizeBytes: 1_400_000 * (1 + (id % 9)),
  ...more,
});

/** A computer with many sessions, one with a few and one with none. */
const SESSIONS: Record<string, DemoSession[]> = {
  'runner-studio': [
    session(1, 'claude', 'Fix the flaky upload test', 'atlas'),
    session(2, 'codex', 'Move the settings page to the new form controls', 'atlas'),
    session(3, 'gemini', 'Explain the retry logic in the sync worker', 'atlas', { archived: true }),
    session(4, 'cursor', 'Landing page copy', 'website', { missingDir: true }),
    session(5, 'opencode', 'Try the new bundler', 'website', { missingDir: true, issue: 'read-failed' }),
    session(6, 'amp', 'Old prototype', 'website', { missingDir: true, unsupported: true }),
    session(7, 'claude', 'Which time zones skip a day?', ''),
    ...Array.from({ length: 420 }, (_, index) =>
      session(100 + index, index % 3 ? 'claude' : 'codex', `Nightly report ${420 - index}`, 'reports'),
    ),
  ],
  'runner-office': [session(1, 'copilot', 'Installer signing', 'desktop'), session(2, 'claude', 'Tray icon', 'desktop')],
};

interface DemoJob {
  requestId: string;
  status: 'running' | 'done' | 'cancelled';
  stopping?: boolean;
  items: Array<Record<string, unknown> & { key: string; status: string }>;
}

export function createDemoSessionImports(deps: {
  refuse(code: string, message: string): Error;
  /** A task to open for whatever was imported on that computer. */
  taskOn(deviceId: string): string | null;
}) {
  const jobs = new Map<string, DemoJob[]>();
  const imported = new Set<string>();
  let count = 0;
  const left = (deviceId: string) =>
    (SESSIONS[deviceId] ?? []).filter((entry) => !imported.has(`${deviceId}/${entry.key}`));

  const run = async (deviceId: string, job: DemoJob) => {
    // A long import takes no longer to watch than a short one.
    const pace = Math.max(1, Math.ceil(job.items.length / 12));
    for (let at = 0; at < job.items.length; at += pace) {
      const now = job.items.slice(at, at + pace);
      for (const item of now) Object.assign(item, { status: 'running', step: 'messages', messagesWritten: 12 });
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      if (job.stopping) {
        for (const item of job.items.slice(at)) Object.assign(item, { status: 'cancelled', step: null });
        job.status = 'cancelled';
        return;
      }
      for (const item of now) {
        const source = left(deviceId).find((entry) => entry.key === item.key);
        const issue = source?.issue ?? (source ? null : 'not-found');
        const status = issue ? 'failed' : source?.missingDir ? 'action' : 'ready';
        Object.assign(item, { status, step: null, issue: issue ?? (status === 'action' ? 'missing-dir' : null) });
        if (issue) continue;
        imported.add(`${deviceId}/${item.key}`);
        Object.assign(item, {
          mode: item.source === 'claude' || item.source === 'codex' ? 'native' : 'handoff',
          harness: item.source === 'codex' ? 'codex' : 'cc',
          sessionId: deps.taskOn(deviceId),
        });
      }
    }
    job.status = 'done';
  };

  const answer = (id: string, data: unknown) => ({
    ref: { collectionId: SESSION_IMPORT_COLLECTION, kind: 'import', id },
    revision: '1',
    display: { title: 'Import' },
    links: [],
    blocks: [{ id: 'import', primitive: 'session-import', fallbackMarkdown: 'Session import', data }],
  });
  const view = (job: DemoJob) => ({
    kind: 'job',
    requestId: job.requestId,
    status: job.status,
    items: job.items.map((item) => ({ ...item })),
  });

  return {
    async get(deviceId: string, request: RemoteResourceGetRequest) {
      const { id } = request.ref;
      if (id === 'scan' || id === 'scan:force') {
        await new Promise((resolve) => setTimeout(resolve, 900));
        const found = left(deviceId);
        return answer(id, {
          kind: 'scan',
          total: found.length,
          candidates: found.map(({ issue: _issue, ...entry }, index) => ({
            ...entry,
            group: entry.groupName || 'dialogue',
            dialogue: entry.groupName === '',
            updatedAt: Date.now() - index * DAY_MS,
            archived: entry.archived === true,
            missingDir: entry.missingDir === true,
            unsupported: entry.unsupported === true,
          })),
          hiddenTotal: 0,
        });
      }
      const requestId = id.slice('job:'.length);
      const known = jobs.get(deviceId) ?? [];
      const job = requestId === 'latest' ? known.at(-1) : known.find((entry) => entry.requestId === requestId);
      return answer(id, job ? view(job) : { kind: 'job', requestId, status: 'missing', items: [] });
    },
    invoke(deviceId: string, request: RemoteActionInvokeRequest) {
      const known = jobs.get(deviceId) ?? [];
      if (request.actionId === 'cancel') {
        const job = known.find((entry) => entry.requestId === request.input?.requestId && entry.status === 'running');
        if (job) job.stopping = true;
        return { result: { cancelled: Boolean(job) }, effects: [] };
      }
      const keys = (request.input?.keys ?? []) as string[];
      if (keys.length === 0 || keys.length > 400) throw deps.refuse('INVALID_PARAMS', 'keys');
      const job: DemoJob = {
        requestId: `demo-session-import-${(count += 1)}`,
        status: 'running',
        items: left(deviceId)
          .filter((entry) => keys.includes(entry.key))
          .map(({ key, source, title }) => ({
            key,
            source,
            title,
            status: 'queued',
            step: null,
            messagesWritten: 0,
            mode: null,
            harness: null,
            issue: null,
            sessionId: null,
          })),
      };
      jobs.set(deviceId, [...known, job]);
      void run(deviceId, job);
      return { result: view(job), effects: [] };
    },
  };
}
