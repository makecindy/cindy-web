import {
  PI_DURABLE_SUBAGENT_CAPABILITIES,
  type SubagentChildRun,
  type SubagentControlAction,
  type SubagentRun,
  type SubagentTranscriptEntry,
} from '@cindy/maker-shared/subagent-workspace';

export const DEMO_PI_SESSION_ID = 'sess-long';
const MINUTE = 60_000;

interface DemoPiRun {
  run: SubagentRun;
  children: SubagentChildRun[];
  entries: SubagentTranscriptEntry[];
}

interface DemoControl {
  taskId?: string;
  action?: SubagentControlAction;
  message?: string;
  childId?: string;
}

/** The subagents of a Pi task, which take instructions. A message with `#refused` or `#offline` fails once. */
export function createDemoPiSubagents(ports: {
  now: () => number;
  changed: (deviceId: string, sessionId: string, runId: string) => void;
}) {
  const bornAt = ports.now();
  const failedOnce = new Set<string>();
  const create = (
    id: string,
    title: string,
    status: SubagentRun['status'],
    children: SubagentChildRun[],
    say: readonly string[],
  ): DemoPiRun => ({
    run: {
      id,
      parentSessionId: DEMO_PI_SESSION_ID,
      provider: 'pi',
      logicalAgentId: id,
      parentToolUseId: `call-${id}`,
      identityAliases: [],
      providerRunIds: [],
      status,
      title,
      model: 'claude-sonnet-4-5',
      capabilities: PI_DURABLE_SUBAGENT_CAPABILITIES,
      startedAt: bornAt - 4 * MINUTE,
      updatedAt: bornAt,
      ...(status === 'running' ? {} : { endedAt: bornAt }),
    },
    children,
    entries: say.map((content, index) => ({
      id: `${id}-${index}`,
      sequence: index,
      role: index === 0 ? 'parent' : 'subagent',
      content,
      occurredAt: bornAt - (4 - index) * MINUTE,
    })),
  });
  const runs = [
    create(
      'demo-pi-pair',
      '在两种系统上复测唤醒',
      'running',
      [
        { id: 'pair-mac', role: 'tester', title: 'macOS 复测', status: 'running', task: '合盖 10 分钟后唤醒。' },
        { id: 'pair-win', role: 'tester', title: 'Windows 复测', status: 'running', task: '睡眠 10 分钟后唤醒。' },
      ],
      ['在 macOS 和 Windows 上各复测一次休眠唤醒后的重连。', '两台机器都已经开始休眠，等待唤醒。'],
    ),
    create(
      'demo-pi-logs',
      '归类过去一周的断线日志',
      'completed',
      [{ id: 'logs-1', role: 'reader', status: 'completed', output: '断线 41 次：31 次票据过期，10 次网络切换。', resultReady: true }],
      ['归类过去一周的断线日志。', '断线 41 次：31 次票据过期，10 次网络切换。'],
    ),
  ];
  const find = (alias: unknown) =>
    runs.find(({ run }) => run.id === alias || run.parentToolUseId === alias);
  const settle = (found: DemoPiRun, status: SubagentRun['status']) => {
    found.run = {
      ...found.run,
      status,
      updatedAt: ports.now(),
      endedAt: status === 'running' ? undefined : ports.now(),
    };
  };
  const refuse = (code: string, message: string) =>
    Object.assign(new Error(`[IPC_ERROR] [${code}] ${message}`), {
      code: 'IPC_ERROR',
      deviceAnswered: true,
    });

  const control = async (deviceId: string, { taskId, action, message, childId }: DemoControl) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const found = find(taskId);
    if (!found) throw refuse('NOT_FOUND', 'PI Subagent run not found');
    const failure = /#(refused|offline)\b/.exec(message ?? '')?.[1];
    const fails = failure && !failedOnce.has(message!) ? failure : null;
    if (fails) failedOnce.add(message!);
    if (fails === 'refused') {
      throw refuse(
        'PRECONDITION_FAILED',
        'This Subagent run belongs to another running Cindy instance. Control it from that window.',
      );
    }
    const running = found.run.status === 'running';
    if (running === (action === 'resume')) {
      throw refuse('UNSUPPORTED_CAPABILITY', 'PI Subagent control requires an active run');
    }
    const targets = found.children.filter((child) => !childId || child.id === childId);
    if (running && !targets.some((child) => child.status === 'running')) return { ok: false, controlled: 0 };
    const add = (role: 'parent' | 'subagent', content: string) => {
      const sequence = found.entries.length;
      found.entries.push({
        id: `${found.run.id}-${sequence}`,
        sequence,
        role,
        content,
        occurredAt: ports.now(),
        ...(role === 'parent' ? { controlAction: action } : {}),
      });
      ports.changed(deviceId, DEMO_PI_SESSION_ID, found.run.id);
    };
    if (action === 'stop') {
      found.children = found.children.map((child) =>
        targets.includes(child) ? { ...child, status: 'stopped' } : child,
      );
      if (!found.children.some((child) => child.status === 'running')) settle(found, 'stopped');
      ports.changed(deviceId, DEMO_PI_SESSION_ID, found.run.id);
    } else {
      if (action === 'resume') {
        found.children = found.children.map((child) =>
          targets.includes(child) ? { ...child, status: 'running', resultReady: false } : child,
        );
        settle(found, 'running');
      }
      add('parent', message ?? '');
      const ids = targets.map(({ id }) => id);
      setTimeout(() => {
        const working = found.children.some(({ id, status }) => ids.includes(id) && status === 'running');
        if (working) add('subagent', '收到，按这个方向继续。');
      }, 1_800);
    }
    if (fails === 'offline') {
      throw Object.assign(new Error('invoke timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });
    }
    return { ok: true, controlled: targets.length };
  };

  return {
    control,
    list: () => runs.map(({ run }) => run),
    detail: (alias: unknown) => {
      const found = find(alias);
      return found
        ? {
            ...found.run,
            children: found.children,
            activity: [],
            transcriptRevision: String(found.entries.length),
          }
        : null;
    },
    transcript: (alias: unknown) => find(alias)?.entries ?? [],
  };
}
