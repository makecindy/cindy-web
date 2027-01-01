import type { ForkReceipt, ForkRequest } from '@cindy/maker-shared/fork-request';

type Made = { id: string; title: string };

/**
 * How a fork goes, by the text of the message it starts from or the question before it. With
 * `#fork-gone` only another model can continue, with `#fork-refused` no model can, and with
 * `#fork-lost` the answer is lost and the session shows up a little later.
 */
export function createDemoForkRequests() {
  const lost = new Map<string, number>();
  const refuse = (code: string, message: string) =>
    Object.assign(new Error(`[IPC_ERROR] ${code} ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });

  return async (request: ForkRequest, text: string, make: () => Promise<Made>): Promise<ForkReceipt<Made>> => {
    const complete = async (): Promise<ForkReceipt<Made>> => ({
      state: 'complete',
      outcome: request.target ? 'history-handoff' : 'native',
      session: await make(),
    });
    if (request.action === 'status') {
      const checks = lost.get(request.requestId);
      if (checks === undefined) return { state: 'not-sent' };
      lost.set(request.requestId, checks + 1);
      if (checks < 2) return { state: 'unknown' };
      lost.delete(request.requestId);
      return complete();
    }
    if (text.includes('#fork-refused') && request.target)
      throw refuse('[MODEL_SELECTION_UNAVAILABLE]', 'The model is unavailable');
    if (/#fork-(?:gone|refused)/.test(text) && !request.target)
      throw refuse('[PRECONDITION_FAILED] [REMOTE_AGENT_UNAVAILABLE]', 'The native history is unavailable');
    if (text.includes('#fork-lost') && !request.target) {
      lost.set(request.requestId, 0);
      throw Object.assign(new Error('Request timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });
    }
    return complete();
  };
}
