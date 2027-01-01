import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShareReceiveReply, ShareReceiveRequest } from './providerShare';
import { ShareReceiver } from './providerShareReceiver';

const LINK = `https://share.example/provider-share/join#${'a'.repeat(43)}`;
const STUDIO = { deviceId: 'studio', name: 'Studio' };
const OFFER = { owner: 'Mia', provider: 'Claude Max' };
const OFFERED: ShareReceiveReply = { status: 'offer', offer: OFFER };

const lost = () => Object.assign(new Error('Request timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });
const unsent = () => Object.assign(new Error('Not connected'), { code: 'NOT_CONNECTED', inFlight: false });
const refused = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });

describe('ShareReceiver', () => {
  const send = vi.fn<(deviceId: string, request: ShareReceiveRequest) => Promise<ShareReceiveReply>>();
  const onJoined = vi.fn();
  let receiver: ShareReceiver;

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    send.mockReset();
    onJoined.mockReset();
    receiver = new ShareReceiver(send, onJoined);
    receiver.setActive(true);
  });
  afterEach(() => {
    receiver.setActive(false);
    vi.useRealTimers();
  });

  const sent = (operation: ShareReceiveRequest['operation']) =>
    send.mock.calls.filter(([, request]) => request.operation === operation);
  const offered = async () => {
    receiver.start(LINK);
    send.mockResolvedValueOnce(OFFERED);
    await receiver.read(STUDIO);
  };
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('sends the link alone, and only to the chosen computer', async () => {
    expect(receiver.start(`Mia invites you: ${LINK}?app=cindycn. See you`)).toBe(true);
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(OFFERED);
    await receiver.read(STUDIO);
    expect(send.mock.calls).toEqual([['studio', { operation: 'preview', link: LINK }]]);
    expect(receiver.getView()).toEqual({ kind: 'offer', computer: STUDIO, offer: OFFER });
  });

  it('does not start with anything but one share link', () => {
    expect(receiver.start('https://share.example/other#x')).toBe(false);
    expect(receiver.start(`${LINK} ${LINK}`)).toBe(false);
    expect(receiver.getView()).toEqual({ kind: 'idle' });
  });

  it('joins once, however often Accept is pressed', async () => {
    await offered();
    send.mockResolvedValueOnce({ status: 'joined' });
    await Promise.all([receiver.accept(), receiver.accept()]);
    expect(sent('accept')).toHaveLength(1);
    expect(receiver.getView()).toEqual({ kind: 'done', computer: STUDIO, outcome: 'joined' });
    expect(onJoined).toHaveBeenCalledExactlyOnceWith('studio');
  });

  it('looks a lost answer up and does not accept again', async () => {
    await offered();
    send.mockRejectedValueOnce(lost());
    await receiver.accept();
    expect(receiver.getView().kind).toBe('checking');

    send.mockRejectedValueOnce(unsent());
    await wait(0);
    send.mockResolvedValueOnce({ status: 'joined' });
    await wait(15_000);
    expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'joined' });
    expect(sent('accept')).toHaveLength(1);
  });

  it('treats a refusal of the share service as unanswered, for it may have joined already', async () => {
    await offered();
    send.mockRejectedValueOnce(refused('[SHARE_UNAVAILABLE] Could not receive provider share'));
    await receiver.accept();
    send.mockResolvedValueOnce(OFFERED);
    await wait(0);
    expect(receiver.getView()).toEqual({ kind: 'offer', computer: STUDIO, offer: OFFER, problem: 'notAccepted' });
    await wait(60_000);
    expect(sent('accept')).toHaveLength(1);
  });

  it('does not guess when the link was used up meanwhile', async () => {
    await offered();
    send.mockResolvedValueOnce({ status: 'unknown' });
    await receiver.accept();
    send.mockResolvedValueOnce({ status: 'invalid' });
    await wait(0);
    expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'uncertain' });
  });

  it('gives up looking for a computer that does not come back', async () => {
    await offered();
    send.mockRejectedValue(lost());
    await receiver.accept();
    await wait(60_000);
    expect(receiver.getView().kind).toBe('checking');
    await wait(60_000);
    expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'uncertain' });
    const calls = send.mock.calls.length;
    await wait(120_000);
    expect(send).toHaveBeenCalledTimes(calls);
  });

  it('stays on the offer when Accept never left', async () => {
    await offered();
    send.mockRejectedValueOnce(unsent());
    await receiver.accept();
    expect(receiver.getView()).toEqual({ kind: 'offer', computer: STUDIO, offer: OFFER, problem: 'offline' });
  });

  it('forgets the link when the panel was closed before the computer turned out to be too old', async () => {
    await offered();
    let refuse = (_error: unknown) => {};
    send.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    const accepting = receiver.accept();
    receiver.leave();
    refuse(refused('Unknown provider group action'));
    await accepting;
    expect(receiver.getView()).toEqual({ kind: 'idle' });
    receiver.setActive(true);
    receiver.chooseAgain();
    expect(receiver.getView()).toEqual({ kind: 'idle' });
  });

  it('lets another computer be chosen when this one is too old', async () => {
    receiver.start(LINK);
    send.mockRejectedValueOnce(refused('[INVALID_PARAMS] unknown provider group action'));
    await receiver.read(STUDIO);
    expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'update' });
    receiver.chooseAgain();
    expect(receiver.getView().kind).toBe('choose');
  });

  describe('while the owner has to approve', () => {
    beforeEach(async () => {
      await offered();
      send.mockResolvedValueOnce({ status: 'pending', code: '4821', requestId: 'r1', expiresAtMs: 1_000_000 + 60_000 });
      await receiver.accept();
      send.mockResolvedValue({ status: 'waiting' });
    });

    it('follows the request until it is decided', async () => {
      expect(receiver.getView()).toMatchObject({ kind: 'pending', code: '4821' });
      send.mockResolvedValueOnce({ status: 'pending', code: '4821', requestId: 'r1', expiresAtMs: 1_060_000 });
      await wait(5_000);
      expect(receiver.getView()).toMatchObject({ kind: 'pending', code: '4821' });
      send.mockResolvedValue({ status: 'declined' });
      await wait(5_000);
      expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'declined' });
      expect(sent('status')).toEqual(Array(2).fill(['studio', { operation: 'status', requestId: 'r1' }]));
      expect(onJoined).not.toHaveBeenCalled();
    });

    it('goes on after the panel was closed and opened again', async () => {
      receiver.leave();
      await wait(30_000);
      expect(sent('status')).toHaveLength(0);
      send.mockResolvedValue({ status: 'joined' });
      receiver.setActive(true);
      await wait(0);
      expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'joined' });
    });

    it('asks for the share itself when the computer forgot the request', async () => {
      send.mockResolvedValueOnce({ status: 'unknown' }).mockResolvedValueOnce({ status: 'joined' });
      await wait(5_010);
      expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'joined' });
    });

    it('still asks for the decision when it comes back late', async () => {
      receiver.setActive(false);
      await wait(600_000);
      send.mockResolvedValue({ status: 'declined' });
      receiver.setActive(true);
      await wait(0);
      expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'declined' });
    });

    it('stops once the request has expired', async () => {
      send.mockImplementation(async (_, request) => ({
        status: request.operation === 'status' ? 'waiting' : 'invalid',
      }));
      await wait(130_000);
      expect(receiver.getView()).toMatchObject({ kind: 'done', outcome: 'uncertain' });
    });

    it('ignores an answer that comes after it was closed', async () => {
      let answer!: (reply: ShareReceiveReply) => void;
      send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      await wait(5_000);
      receiver.close();
      answer({ status: 'joined' });
      await wait(0);
      expect(receiver.getView()).toEqual({ kind: 'idle' });
      expect(onJoined).not.toHaveBeenCalled();
    });

    it('does not let a closed request hold up the next one', async () => {
      send.mockReturnValueOnce(new Promise(() => undefined));
      await wait(5_000);
      receiver.close();

      await offered();
      send.mockResolvedValueOnce({ status: 'pending', code: '1111', requestId: 'r2', expiresAtMs: 9_000_000 });
      await receiver.accept();
      await wait(5_000);
      expect(sent('status').at(-1)).toEqual(['studio', { operation: 'status', requestId: 'r2' }]);
    });
  });

  it('forgets a link whose Accept turned out unsent after the panel closed', async () => {
    await offered();
    let fail!: (error: unknown) => void;
    send.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const accepting = receiver.accept();
    receiver.leave();
    fail(unsent());
    await accepting;
    receiver.setActive(true);
    expect(receiver.getView()).toEqual({ kind: 'idle' });
    receiver.chooseAgain();
    expect(receiver.getView()).toEqual({ kind: 'idle' });
  });

  it('forgets a link that was not accepted when the panel closes', async () => {
    await offered();
    receiver.leave();
    expect(receiver.getView()).toEqual({ kind: 'idle' });
    receiver.chooseAgain();
    await receiver.accept();
    expect(receiver.getView()).toEqual({ kind: 'idle' });
    expect(sent('accept')).toHaveLength(0);
  });
});
