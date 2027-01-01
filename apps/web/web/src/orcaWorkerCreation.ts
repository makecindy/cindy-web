import type { OrcaTeamWorker } from '@cindy/maker-shared/orca-team';
import { api } from './api';
import type { MessageKey } from './i18n';
import { isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { isAnswerLost } from './net/uncertainDelivery';
import type {
  OrcaCreateWorkerOptions,
  OrcaEnableTeamOptions,
  OrcaTeamMutationResult,
} from './types';

const RECOVERY_ATTEMPTS = 4;
const RECOVERY_DELAY_MS = 3_000;
const RECOVERY_DEADLINE_MS = 30_000;

const HOST_ERROR_CODES = [
  'WORKER_LIMIT_HARD_EXCEEDED',
  'NO_PROVIDER_FOR_AGENT',
  'PROVIDER_ROUTE_UNAVAILABLE',
  'BUDGET_MODEL_REQUIRES_API_MODE',
  'INVALID_PARAMS',
  'PRECONDITION_FAILED',
  'WORKER_CREATION_IN_PROGRESS',
  'WORKER_NOT_FOUND',
  'WORKER_STATE_CHANGED',
  'DUPLICATE_LABEL',
  'PLUGIN_ENGINE_CANNOT_LEAD',
] as const;

export function orcaWorkerErrorKey(error: unknown): MessageKey | null {
  if (isDeviceMissingChannelError(error)) return 'orca.error.unsupported';
  const code = readHostErrorCode(error);
  if (code === 'ORCA_CREATE_UNCONFIRMED') return 'orca.error.unconfirmed';
  const known = HOST_ERROR_CODES.find((candidate) => candidate === code);
  return known ? `orca.error.${known}` : null;
}

interface RequestedWorker {
  role?: string;
  label?: string;
  agent?: string;
  model?: string;
  modelGroup?: string;
  executionDeviceId?: string;
}

function isRequested(worker: OrcaTeamWorker, requested: RequestedWorker): boolean {
  return (
    worker.label?.toLowerCase() === requested.label?.toLowerCase() &&
    (!requested.role || worker.role === requested.role) &&
    (!requested.agent || Boolean(requested.modelGroup) || worker.agentKind === requested.agent) &&
    (!requested.model || worker.model === requested.model) &&
    worker.executionDevice?.deviceId === requested.executionDeviceId
  );
}

async function findWorker(
  leadThreadId: string,
  requested: RequestedWorker,
): Promise<OrcaTeamWorker | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(null);
    }, RECOVERY_DEADLINE_MS);
  });
  const search = async () => {
    for (let attempt = 0; attempt < RECOVERY_ATTEMPTS && !expired; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RECOVERY_DELAY_MS));
      const workers = await api.listOrcaWorkers(leadThreadId).catch(() => []);
      const found = workers.find((worker) => isRequested(worker, requested));
      if (found) return found;
    }
    return null;
  };
  try {
    return await Promise.race([search(), expiry]);
  } finally {
    clearTimeout(timer);
  }
}

function unconfirmed(cause: unknown): Error {
  return Object.assign(new Error('[ORCA_CREATE_UNCONFIRMED] Worker creation could not be confirmed'), {
    code: 'ORCA_CREATE_UNCONFIRMED',
    cause,
  });
}

async function confirmCreation(
  leadThreadId: string,
  error: unknown,
  requested: RequestedWorker,
  task: string | undefined,
): Promise<OrcaTeamMutationResult> {
  const worker = requested.label ? await findWorker(leadThreadId, requested) : null;
  if (worker) {
    return {
      ok: true,
      workerId: worker.workerId,
      workerSessionId: worker.sessionId,
      ...(task?.trim() ? { dispatchUnconfirmed: true } : {}),
    };
  }
  throw unconfirmed(error);
}

export async function startOrcaTeam(
  leadThreadId: string,
  options: OrcaEnableTeamOptions,
): Promise<OrcaTeamMutationResult> {
  try {
    return await api.enableOrcaTeam(leadThreadId, options);
  } catch (error) {
    if (readHostErrorCode(error) === 'ALREADY_EXISTS') throw unconfirmed(error);
    if (!isAnswerLost(error)) throw error;
    return confirmCreation(
      leadThreadId,
      error,
      { ...options, agent: options.workerAgent },
      options.delegateTask,
    );
  }
}

export async function createOrcaTeamWorker(
  leadThreadId: string,
  options: OrcaCreateWorkerOptions,
): Promise<OrcaTeamMutationResult> {
  try {
    return await api.createOrcaWorker(leadThreadId, options);
  } catch (error) {
    if (!isAnswerLost(error)) throw error;
    return confirmCreation(leadThreadId, error, options, options.initialTask);
  }
}
