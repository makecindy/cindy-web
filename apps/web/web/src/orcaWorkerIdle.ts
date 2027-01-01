import { api } from './api';
import { isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { isAnswerLost } from './net/uncertainDelivery';

export type OrcaWorkerIdleFailure =
  | { kind: 'gone' | 'unsupported' | 'unconfirmed' }
  /** `reason` is what the computer said, or null when the request never reached it. */
  | { kind: 'failed'; reason: string | null };

/** Sets a Worker to idle, which stops its turn. Null once it is idle, whoever did it. */
export async function idleOrcaWorker(
  leadThreadId: string,
  workerId: string,
): Promise<OrcaWorkerIdleFailure | null> {
  try {
    await api.idleOrcaWorker(leadThreadId, workerId);
    return null;
  } catch (error) {
    if (isAnswerLost(error)) {
      const idle = await api
        .listOrcaWorkers(leadThreadId)
        .then((workers) => workers.some((w) => w.workerId === workerId && w.status === 'idle'))
        .catch(() => false);
      return idle ? null : { kind: 'unconfirmed' };
    }
    const code = readHostErrorCode(error);
    if (code === 'ALREADY_IDLE') return null;
    if (code === 'WORKER_NOT_FOUND') return { kind: 'gone' };
    if (isDeviceMissingChannelError(error)) return { kind: 'unsupported' };
    const answered = (error as { deviceAnswered?: unknown }).deviceAnswered === true;
    return { kind: 'failed', reason: answered ? (error as Error).message : null };
  }
}
