import type { TaskReference } from '../../taskLinks';
import { loadTaskReferences, type QueuedTaskReferences } from '../taskReferences';
import type { BrowserRuntimeContext } from './context';
import { createRuntimeError } from './helpers';

export async function attachTaskReferences(
  runtime: BrowserRuntimeContext,
  executorId: string,
  references: readonly TaskReference[] | undefined,
  assertNotStopped: () => void,
): Promise<QueuedTaskReferences> {
  if (!references?.length) return {};
  const scopeGeneration = runtime.scopeGeneration;
  let loaded: QueuedTaskReferences;
  try {
    loaded = await loadTaskReferences(runtime, executorId, references);
  } catch (error) {
    // Stop wins over a lost connection, which would send the message again later.
    assertNotStopped();
    // Nothing was sent yet, so a timeout here must not look like an unconfirmed delivery.
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      uncertainDelivery: false,
    });
  }
  if (runtime.scopeGeneration !== scopeGeneration) {
    throw createRuntimeError('Account changed while sending', {
      code: 'ACCOUNT_SCOPE_CHANGED',
      uncertainDelivery: false,
    });
  }
  assertNotStopped();
  return loaded;
}
