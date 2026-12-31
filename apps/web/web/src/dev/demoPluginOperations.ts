import type { RemoteActionInvokeRequest, RemoteActionInvokeResponse } from '@cindy/device-link';

const RUNNING_MS = 2_500;

interface DemoOperation {
  deviceId: string;
  receipt: { operationId: string; phase: 'running' | 'succeeded' | 'cancelled'; errorCode?: string };
  timer: ReturnType<typeof setTimeout>;
}

const refuse = (code: string, message: string): never => {
  throw Object.assign(new Error(`[IPC_ERROR] [${code}] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
};

/** Carries out changes of installed plugins the way a computer does: they go on without the page. */
export function createDemoPluginOperations(host: {
  /** Null when the plugin cannot be uninstalled. */
  approvalOf(deviceId: string, pluginId: string): string | null;
  uninstall(deviceId: string, pluginId: string): void;
}) {
  const operations = new Map<string, DemoOperation>();

  const begin = (deviceId: string, request: RemoteActionInvokeRequest): DemoOperation => {
    const { operationId, kind, expectedInstalledApproval } = request.input ?? {};
    const id = String(operationId);
    const known = operations.get(id);
    if (known) return known;
    if (kind !== 'uninstall') return refuse('INVALID_PARAMS', 'Invalid plugin management request');
    const pluginId = request.resourceRef?.id ?? '';
    const approval = host.approvalOf(deviceId, pluginId);
    if (!approval || approval !== expectedInstalledApproval) {
      return refuse('NOT_FOUND', 'Plugin management request is no longer available');
    }
    const operation: DemoOperation = {
      deviceId,
      receipt: { operationId: id, phase: 'running' },
      timer: setTimeout(() => {
        host.uninstall(deviceId, pluginId);
        operation.receipt = { operationId: id, phase: 'succeeded' };
      }, RUNNING_MS),
    };
    operations.set(id, operation);
    return operation;
  };

  return {
    invoke(deviceId: string, request: RemoteActionInvokeRequest): RemoteActionInvokeResponse | null {
      if (request.actionId === 'management:begin') {
        return { effects: [], result: { ...begin(deviceId, request).receipt } };
      }
      if (request.actionId !== 'management:operation' && request.actionId !== 'management:cancel') return null;
      const id = String(request.input?.operationId);
      const operation = operations.get(id);
      if (operation?.deviceId !== deviceId) {
        return refuse('NOT_FOUND', 'Plugin management request is no longer available');
      }
      if (request.actionId === 'management:cancel' && operation.receipt.phase === 'running') {
        clearTimeout(operation.timer);
        operation.receipt = { operationId: id, phase: 'cancelled', errorCode: 'MUTATION_CANCELLED' };
      }
      return { effects: [], result: { ...operation.receipt } };
    },
  };
}
