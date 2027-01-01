import { randomUuid } from '../net/browserCrypto';
import type { RemoteActionInvokeRequest, RemoteActionInvokeResponse } from '@cindy/device-link';

const RUNNING_MS = 2_500;

export interface DemoPluginUpdate {
  pluginId: string;
  releaseId: string;
  version: string;
  /** What the computer asks before it goes on, without the ids. */
  consent?: Record<string, unknown>;
}

interface DemoOperation {
  deviceId: string;
  receipt: {
    operationId: string;
    phase: 'running' | 'confirmation' | 'succeeded' | 'cancelled';
    errorCode?: string;
    consent?: Record<string, unknown>;
  };
  timer?: ReturnType<typeof setTimeout>;
  carryOut(): void;
}

const refuse = (code: string, message: string): never => {
  throw Object.assign(new Error(`[IPC_ERROR] [${code}] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
};
const gone = () => refuse('NOT_FOUND', 'Plugin management request is no longer available');

/** Carries out changes of the plugins the way a computer does: they go on without the page. */
export function createDemoPluginOperations(host: {
  find(
    deviceId: string,
    pluginId: string,
  ): { approval: string; builtin?: boolean; update?: DemoPluginUpdate } | undefined;
  uninstall(deviceId: string, pluginId: string): void;
  update(deviceId: string, pluginId: string): void;
  offer(deviceId: string, marketId: unknown): { item: Record<string, unknown>; consent: Record<string, unknown> } | undefined;
  install(deviceId: string, item: Record<string, unknown>): void;
}) {
  const operations = new Map<string, DemoOperation>();

  const run = (operation: DemoOperation) => {
    operation.receipt = { operationId: operation.receipt.operationId, phase: 'running' };
    operation.timer = setTimeout(() => {
      operation.carryOut();
      operation.receipt = { operationId: operation.receipt.operationId, phase: 'succeeded' };
    }, RUNNING_MS);
  };

  const begin = (deviceId: string, request: RemoteActionInvokeRequest): DemoOperation => {
    const { operationId, kind, expectedInstalledApproval, expectedReleaseId } = request.input ?? {};
    const id = String(operationId);
    const known = operations.get(id);
    if (known) return known;
    if (kind !== 'uninstall' && kind !== 'install') return refuse('INVALID_PARAMS', 'Invalid plugin management request');
    const ask = (consent: Record<string, unknown>) => ({
      operationId: id,
      phase: 'confirmation' as const,
      consent: { ...consent, requestId: randomUuid() },
    });
    if (kind === 'install' && !request.resourceRef) {
      const offer = host.offer(deviceId, request.input?.pluginId);
      if (!offer) return refuse('ALREADY_EXISTS', 'The plugin is installed or not available');
      if (offer.item.releaseId !== expectedReleaseId) return refuse('PLUGIN_RELEASE_CHANGED', 'Another release is offered');
      const operation = { deviceId, receipt: ask(offer.consent), carryOut: () => host.install(deviceId, offer.item) };
      operations.set(id, operation);
      return operation;
    }
    const pluginId = request.resourceRef?.id ?? '';
    const plugin = host.find(deviceId, pluginId);
    if (!plugin || plugin.approval !== expectedInstalledApproval) return gone();
    if (kind === 'uninstall' ? plugin.builtin : plugin.update?.releaseId !== expectedReleaseId) return gone();
    const operation: DemoOperation = {
      deviceId,
      receipt: { operationId: id, phase: 'running' },
      carryOut: () => (kind === 'uninstall' ? host.uninstall : host.update)(deviceId, pluginId),
    };
    operations.set(id, operation);
    const consent = kind === 'install' ? plugin.update?.consent : undefined;
    if (consent) operation.receipt = ask(consent);
    else run(operation);
    return operation;
  };

  return {
    invoke(deviceId: string, request: RemoteActionInvokeRequest): RemoteActionInvokeResponse | null {
      if (request.actionId === 'management:begin') {
        return { effects: [], result: { ...begin(deviceId, request).receipt } };
      }
      if (!['management:operation', 'management:answer', 'management:cancel'].includes(request.actionId)) return null;
      const { requestId, confirmed } = request.input ?? {};
      const id = String(request.input?.operationId);
      const operation = operations.get(id);
      if (operation?.deviceId !== deviceId) return gone();
      const { phase, consent } = operation.receipt;
      const isAnswer = request.actionId === 'management:answer';
      if (isAnswer && (!consent || consent.requestId !== requestId)) return gone();
      if (isAnswer && confirmed === true) {
        run(operation);
      } else if (request.actionId !== 'management:operation' && (phase === 'running' || phase === 'confirmation')) {
        clearTimeout(operation.timer);
        operation.receipt = { operationId: id, phase: 'cancelled', errorCode: 'MUTATION_CANCELLED' };
      }
      return { effects: [], result: { ...operation.receipt } };
    },
  };
}
