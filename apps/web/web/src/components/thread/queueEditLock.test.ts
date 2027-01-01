import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { queueEditUnlock } from './queueEditLock';

describe('queueEditUnlock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(api, 'subscribeEvents').mockImplementation(() => () => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['CINDY_APP_UPGRADING', 'IPC_ERROR'],
    ['CINDY_UPSTREAM_DISCONNECTED', 'IPC_ERROR'],
  ])('retries releasing a queued edit lock after %s (%s)', async (message, code) => {
    const setLock = vi
      .fn<Parameters<typeof queueEditUnlock>[3]>()
      .mockRejectedValueOnce(Object.assign(new Error(message), { code }))
      .mockResolvedValueOnce(undefined);

    const handle = queueEditUnlock(
      'dev-1::thread-1',
      'client-1',
      'cn:user-1',
      setLock,
      `lock-${message}`,
    );
    handle.release();

    await vi.advanceTimersByTimeAsync(0);
    expect(setLock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(setLock).toHaveBeenCalledTimes(2);
    expect(setLock).toHaveBeenLastCalledWith('dev-1::thread-1', 'client-1', false, {
      editLockId: `lock-${message}`,
    });
    handle.finish();
  });
});
