import { registerAccountCacheReset } from '../accountCacheReset';

/** Each computer runs one call, reading, or preview at a time, so the next one waits until it lets go. */
const pending = new Map<string, Promise<unknown>>();
let generation = 0;

export const voiceReleased = (deviceId: string): Promise<unknown> =>
  pending.get(deviceId) ?? Promise.resolve();

/** `done` settles once `deviceId` has let go. */
export function releaseVoice(deviceId: string, done: Promise<unknown>): void {
  const prev = pending.get(deviceId);
  const next = (prev ? Promise.allSettled([prev, done]) : Promise.allSettled([done])).then(() => {
    if (pending.get(deviceId) === next) pending.delete(deviceId);
  });
  pending.set(deviceId, next);
}

/** Ends an open or still-opening voice session on `deviceId`, serializing the next one behind it. */
export function releasePendingVoice(
  deviceId: string,
  opening: Promise<unknown>,
  opened: boolean,
  end: () => Promise<unknown>,
): void {
  const startedGeneration = generation;
  const ended = end();
  // The first `end` may have come too early for the computer to have anything to end.
  releaseVoice(
    deviceId,
    opened
      ? ended
      : opening.then(
          () => (generation === startedGeneration ? end() : undefined),
          () => ended,
        ),
  );
}

registerAccountCacheReset(() => {
  generation += 1;
  pending.clear();
});
