import {
  DL_REMOTE_TERMINAL_CHANNEL,
  REMOTE_TERMINAL_MAX_INPUT_BYTES,
  REMOTE_TERMINAL_OPEN_TIMEOUT_MS,
  remoteTerminalErrorCode,
} from '@cindy/device-link';
import {
  noteTerminalClosed,
  noteTerminalOpening,
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  REMOTE_TERMINAL_STORAGE_REQUIRED,
  remoteTerminalRefusal,
  type WebTerminalRequest,
} from '../remoteTerminal';
import { LINK_OPEN_BUDGET_MS } from '../browserController';
import type { BrowserRuntimeContext } from './context';

export async function remoteTerminalRequest(
  runtime: BrowserRuntimeContext,
  deviceId: string,
  request: WebTerminalRequest,
): Promise<unknown> {
  // The computer refuses more. A longer request would also be split into several frames, and the
  // plain-text guard only recognizes the first.
  if (
    request.op === 'write' &&
    new TextEncoder().encode(request.data).byteLength > REMOTE_TERMINAL_MAX_INPUT_BYTES
  ) {
    throw remoteTerminalRefusal('REMOTE_TERMINAL_INPUT_TOO_LARGE');
  }
  return runtime.runOrProxy(
    'remoteTerminalRequest',
    [deviceId, request],
    () => requestOnLeader(runtime, deviceId, request),
    { timeoutMs: REMOTE_TERMINAL_OPEN_TIMEOUT_MS + LINK_OPEN_BUDGET_MS + 5_000 },
  );
}

async function requestOnLeader(
  runtime: BrowserRuntimeContext,
  deviceId: string,
  request: WebTerminalRequest,
): Promise<unknown> {
  try {
    const reply = await runtime.controller.invoke<unknown>(
      deviceId,
      DL_REMOTE_TERMINAL_CHANNEL,
      [request],
      {
        noResultCache: true,
        ...(request.op === 'close'
          ? {}
          : {
              checkCarrier: (carrier) => {
                if (!runtime.controller.isCarrierEndToEndEncrypted(deviceId, carrier)) {
                  throw remoteTerminalRefusal(REMOTE_TERMINAL_ENCRYPTION_REQUIRED);
                }
                if (request.op === 'open' && !noteTerminalOpening(deviceId, request.sessionId)) {
                  throw remoteTerminalRefusal(REMOTE_TERMINAL_STORAGE_REQUIRED);
                }
              },
            }),
      },
    );
    if (request.op === 'close') noteTerminalClosed(deviceId, request.sessionId);
    return reply;
  } catch (error) {
    const gone =
      request.op === 'open'
        ? (error as { deviceAnswered?: unknown }).deviceAnswered === true
        : remoteTerminalErrorCode(String((error as Error)?.message)) ===
          'REMOTE_TERMINAL_NOT_FOUND';
    if (gone && request.op !== 'status') noteTerminalClosed(deviceId, request.sessionId);
    throw error;
  }
}
