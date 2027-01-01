/** A computer does one call or reading at a time, so the next one waits until it let go of the last. */
let released: Promise<unknown> = Promise.resolve();

export const voiceReleased = (): Promise<unknown> => released;

/** `done` settles once the computer has let go. */
export function releaseVoice(done: Promise<unknown>): void {
  released = Promise.allSettled([released, done]);
}
