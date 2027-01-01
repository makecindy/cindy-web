/** A little time to fill, so that the first sounds do not come in pieces. */
const START_DELAY_S = 0.1;
/** What the browser may take on top of the length of the sound, before it counts as stuck. */
const STALL_MS = 15_000;

/** Plays 16-bit mono sound in the order it arrives. Browsers only let it sound when made in a click. */
export class PcmPlayer {
  readonly context = new AudioContext();
  /** Where the sound goes: to the speaker, or to something before it. */
  output: AudioNode = this.context.destination;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private endsAt = 0;
  private closed = false;

  constructor() {
    void this.context.resume().catch(() => undefined);
  }

  /** Tells when this piece plays, in seconds of the player's own clock. */
  enqueue(pcm: Uint8Array, sampleRate: number): { startsAt: number; length: number } | null {
    const length = Math.floor(pcm.byteLength / 2);
    if (this.closed || length === 0) return null;
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const buffer = this.context.createBuffer(1, length, sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) samples[i] = view.getInt16(i * 2, true) / 32_768;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
    const now = this.context.currentTime;
    const startsAt = this.endsAt > now ? this.endsAt : now + START_DELAY_S;
    source.start(startsAt);
    this.endsAt = startsAt + buffer.duration;
    return { startsAt, length: buffer.duration };
  }

  /** Forgets what is still to play. */
  clear(): void {
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.endsAt = 0;
  }

  secondsLeft(): number {
    return this.closed ? 0 : Math.max(0, this.endsAt - this.context.currentTime);
  }

  /** Waits until at most this much is left to hear. */
  async playedDownTo(seconds: number): Promise<void> {
    const deadline = Date.now() + this.secondsLeft() * 1_000 + STALL_MS;
    for (let left = this.secondsLeft(); left > seconds; left = this.secondsLeft()) {
      if (Date.now() > deadline) throw new Error('The sound does not play');
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, (left - seconds) * 1_000)));
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    void this.context.close().catch(() => undefined);
  }
}
