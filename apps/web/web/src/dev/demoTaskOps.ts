import { MACHINE_STATUS_CHANNEL, PEER_APP_UPDATE_CHANNEL, WOL_WAKE_CHANNEL } from '@cindy/device-link';
import type { QueuedMessagePayload } from '../net/runtime/helpers';
import type { UnifiedThread } from '../types';
import { createDemoBranches } from './demoBranches';

export const DEMO_TASK_OPS_CHANNELS: ReadonlySet<string> = new Set([
  'worktree:detect-cwd',
  'worktree:list-branches',
  'worktree:branch-sync-status',
  'worktree:checkout',
  'worktree:sync-branch',
  'worktree:removal-preview',
  'worktree:restore-status',
  'worktree:restore-for-session',
  'maker:session:create-and-enqueue',
  'local-db:sessions:project-archive',
  MACHINE_STATUS_CHANNEL,
  PEER_APP_UPDATE_CHANNEL,
  WOL_WAKE_CHANNEL,
]);

const FALLBACK_REPO = '/workspace/design-system';
const PLAIN_FOLDERS = new Set(['/workspace/runcindy-docs']);
const DIRTY_SESSIONS = new Set(['sess-orca-checkout', 'sess-long', 'sess-weekly-notes']);
const BRANCHES = [
  'main',
  'nara',
  'release/0.19',
  'cindy/nara-ui-polish',
  'cindy/ws-reconnect',
  'feat/voice-dictation',
  'fix/safari-composer-focus',
  'origin/main',
  'origin/feat/device-vitals',
  'origin/fix/relay-backoff',
];
const GB = 1024 ** 3;

interface MachineShape {
  cores: number;
  cpu: number;
  sway: number;
  memory: [free: number, total: number];
  disk: [free: number, total: number];
  idleSeconds: number;
}

const MACHINES: Readonly<Record<string, MachineShape>> = {
  'runner-studio': {
    cores: 14,
    cpu: 46,
    sway: 18,
    memory: [15.2 * GB, 48 * GB],
    disk: [412 * GB, 994 * GB],
    idleSeconds: 12,
  },
  'runner-linux': {
    cores: 32,
    cpu: 91,
    sway: 5,
    memory: [38 * GB, 128 * GB],
    disk: [71 * GB, 1900 * GB],
    idleSeconds: 3 * 3600,
  },
  'runner-office': {
    cores: 8,
    cpu: 7,
    sway: 4,
    memory: [9.4 * GB, 16 * GB],
    disk: [205 * GB, 512 * GB],
    idleSeconds: 47 * 60,
  },
};

const UPDATES: Readonly<Record<string, { state: string; targetVersion?: string }>> = {
  'runner-studio': { state: 'up-to-date' },
  'runner-linux': { state: 'ready', targetVersion: '0.20.0' },
  'runner-office': { state: 'available', targetVersion: '0.20.0' },
};

const DEMO_DOWNLOAD_MS = 6_000;
const DEMO_RELAUNCH_MS = 5_000;

interface DemoTaskOpsHost {
  threads: () => UnifiedThread[];
  thread: (deviceId: string, sessionId: string) => UnifiedThread | undefined;
  appVersion: (deviceId: string) => string | null;
  call: (deviceId: string, channel: string, args: unknown[]) => Promise<unknown>;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'task';

export function createDemoTaskOps(host: DemoTaskOpsHost) {
  const wokenAt = new Map<string, number>();
  const installs = new Map<string, { startedAt: number; targetVersion: string }>();
  const updatePolicies = new Map<string, Record<string, unknown>>();
  const branches = createDemoBranches();
  const missingWorktrees = new Map([
    ['sess-archived-1', '/workspace/cindy/.worktrees/relay-handshake'],
  ]);

  const projectThreads = (
    deviceId: string,
    directory: string,
    status: UnifiedThread['status'],
  ) =>
    host
      .threads()
      .filter(
        (thread) =>
          thread.executorId === deviceId &&
          thread.status === status &&
          !thread.isBuddyThread &&
          thread.orcaRole !== 'worker' &&
          (thread.projectDir === directory || thread.workingDir === directory),
      );
  const blockOf = (thread: UnifiedThread) =>
    thread.running ? 'running' : thread.pinned ? 'pinned' : null;

  const createAndEnqueue = async (deviceId: string, request: Record<string, unknown>) => {
    const sessionId = String(request.id ?? '');
    const first = request.firstMessage as QueuedMessagePayload;
    const worktree = asRecord(request.worktree);
    const baseRepo = String(worktree.baseRepo ?? '');
    const fellBack = baseRepo === FALLBACK_REPO;
    if (!host.thread(deviceId, sessionId)) {
      await host.call(deviceId, 'maker:create-session', [request]);
      const thread = host.thread(deviceId, sessionId);
      if (thread && !fellBack) {
        thread.workingDir = `${baseRepo}/.worktrees/${slugOf(first.text ?? '')}`;
        thread.projectDir = baseRepo;
      }
    }
    await host.call(deviceId, 'maker:input:enqueue', [sessionId, first]);
    return {
      sessionId,
      status: 'active',
      ...(fellBack ? { worktreeFallbackToBaseDir: true } : {}),
    };
  };

  return {
    async invoke(deviceId: string, channel: string, args: unknown[]): Promise<unknown> {
      switch (channel) {
        case 'worktree:detect-cwd': {
          const cwd = String(asRecord(args[0]).cwd ?? '');
          if (PLAIN_FOLDERS.has(cwd)) return { isGitRepo: false, supportsOnDemand: false };
          return {
            isGitRepo: true,
            supportsOnDemand: true,
            gitInstalled: true,
            isInsideWorktree: cwd.includes('/.worktrees/'),
            repoRoot: cwd,
            currentBranch: branches.current(cwd),
            supportsCheckout: true,
          };
        }
        case 'worktree:list-branches': {
          const baseRepo = String(asRecord(args[0]).baseRepo ?? '');
          return {
            branches: BRANCHES,
            current: branches.current(baseRepo),
            remoteDefaultBranch: 'refs/remotes/origin/main',
          };
        }
        case 'worktree:checkout':
          return branches.checkout(asRecord(args[0]));
        case 'worktree:branch-sync-status':
          return branches.syncStatus(asRecord(args[0]));
        case 'worktree:sync-branch':
          return branches.sync(asRecord(args[0]));
        case 'worktree:removal-preview': {
          const sessionId = String(args[0] ?? '');
          const dirty = DIRTY_SESSIONS.has(sessionId);
          const thread = host.thread(deviceId, sessionId);
          return {
            hasWorktree: dirty || Boolean(thread?.workingDir?.includes('/.worktrees/')),
            dirty,
          };
        }
        case 'worktree:restore-status': {
          const worktreePath = missingWorktrees.get(String(args[0] ?? ''));
          return worktreePath
            ? { state: 'restorable', worktreePath, autoRestoreFailed: true, hasSnapshot: true }
            : { state: 'none' };
        }
        case 'worktree:restore-for-session':
          missingWorktrees.delete(String(args[0] ?? ''));
          return { ok: true, snapshotApplied: true };
        case 'maker:session:create-and-enqueue':
          return createAndEnqueue(deviceId, asRecord(args[0]));
        case 'local-db:sessions:project-archive': {
          const request = asRecord(args[0]);
          const directory = String(request.directory ?? '');
          const restoring = request.action === 'unarchive';
          const threads = projectThreads(deviceId, directory, restoring ? 'archived' : 'active');
          if (request.operation !== 'apply') {
            return threads.map((thread) => ({
              id: thread.sessionId,
              blocked: restoring ? null : blockOf(thread),
              hasWorktree: Boolean(thread.workingDir?.includes('/.worktrees/')),
            }));
          }
          const target = threads.find((thread) => thread.sessionId === request.sessionId);
          if (!target) return 'changed';
          const block = restoring ? null : blockOf(target);
          if (block) return block;
          await host.call(deviceId, 'local-db:sessions:patch-meta', [
            target.sessionId,
            { status: restoring ? 'active' : 'archived' },
          ]);
          return 'updated';
        }
        case MACHINE_STATUS_CHANNEL: {
          const shape = MACHINES[deviceId];
          if (!shape) return null;
          const beat = Math.sin(Date.now() / 24_000 + shape.cores);
          return {
            capturedAt: new Date().toISOString(),
            cpu: {
              logicalCores: shape.cores,
              busyPercent: Math.round(shape.cpu + beat * shape.sway),
              loadAverage1m: null,
            },
            memory: { totalBytes: shape.memory[1], availableBytes: shape.memory[0] },
            disk: { freeBytes: shape.disk[0], totalBytes: shape.disk[1] },
            idleSeconds: shape.idleSeconds,
            onBattery: false,
            runningTasks: host
              .threads()
              .filter((thread) => thread.executorId === deviceId && thread.running).length,
          };
        }
        case WOL_WAKE_CHANNEL: {
          const request = args[0] as { op: string; action?: string; targetDeviceId?: string };
          await new Promise((resolve) => setTimeout(resolve, 500));
          if (request.op === 'power') {
            // Restarting works; the other two show what a refusal looks like.
            if (request.action !== 'restart') throw new Error('[WOL_POWER_UNSUPPORTED] demo');
            return { version: 1, action: request.action, accepted: true, scheduledAt: Date.now() };
          }
          if (request.op === 'wake') {
            const targetDeviceId = String(request.targetDeviceId);
            if (Date.now() - (wokenAt.get(targetDeviceId) ?? 0) < 10_000) throw new Error('[WOL_RATE_LIMITED] demo');
            wokenAt.set(targetDeviceId, Date.now());
            return { version: 1, targetDeviceId, proxyDeviceId: deviceId, alreadyOnline: false, packetsSent: 3 };
          }
          return {
            version: 1,
            selfSubnets: ['192.168.1.0/24'],
            wakeableTargets:
              deviceId === 'runner-studio'
                ? [{ deviceId: 'runner-mini', subnetCidrs: ['192.168.1.0/24'], updatedAt: Date.now() }]
                : [],
            remotePowerEnabled: deviceId !== 'runner-office',
            supportedPowerActions: ['sleep', 'restart', 'shutdown'],
          };
        }
        case PEER_APP_UPDATE_CHANNEL: {
          const update = UPDATES[deviceId];
          const request = asRecord(args[0]);
          const targetVersion = update?.targetVersion;
          if (request.action === 'install') {
            if (!targetVersion || installs.has(deviceId)) {
              throw new Error(`[PEER_APP_UPDATE_${targetVersion ? 'BUSY' : 'NO_UPDATE'}] demo`);
            }
            if (request.expectedVersion !== targetVersion) {
              throw new Error('[PEER_APP_UPDATE_VERSION_CHANGED] demo');
            }
            installs.set(deviceId, { startedAt: Date.now(), targetVersion });
            return { version: 1, accepted: true, state: 'downloading', targetVersion };
          }
          if (request.action === 'set-policy') {
            await new Promise((resolve) => setTimeout(resolve, 600));
            const { action: _, ...change } = request;
            updatePolicies.set(deviceId, { ...updatePolicies.get(deviceId), ...change });
          }
          const currentVersion = host.appVersion(deviceId) ?? '0.19.4';
          // The Linux build cannot install without someone at the computer.
          const policy =
            deviceId === 'runner-linux'
              ? {}
              : {
                  canManageAutoUpdate: true,
                  unattendedInstallSupported: true,
                  autoRelaunchOnIdle: false,
                  autoUpdateWindow: null,
                  timeZone: 'Asia/Shanghai',
                  ...updatePolicies.get(deviceId),
                };
          const install = installs.get(deviceId);
          if (install) {
            const elapsed = Date.now() - install.startedAt;
            if (elapsed >= DEMO_DOWNLOAD_MS + DEMO_RELAUNCH_MS) {
              return { version: 1, currentVersion: install.targetVersion, state: 'up-to-date', ...policy };
            }
            return {
              version: 1,
              currentVersion,
              state: elapsed < DEMO_DOWNLOAD_MS ? 'downloading' : 'relaunching',
              targetVersion: install.targetVersion,
            };
          }
          return {
            version: 1,
            currentVersion,
            busy: host.threads().some((thread) => thread.executorId === deviceId && thread.running),
            platform: deviceId === 'runner-linux' ? 'linux' : deviceId === 'runner-office' ? 'win32' : 'darwin',
            ...(update ?? { state: 'unsupported' }),
            ...policy,
          };
        }
        default:
          return null;
      }
    },
  };
}
