import captureUrl from './captureWorklet.js?url&no-inline';
import { PcmPlayer } from './pcmPlayer';

export interface PlaybackPosition {
  itemId: string;
  playedMs: number;
}

const CUES = { connected: [523, 784], lost: [392, 262], back: [392, 523] } as const;
const NOTE_S = 0.12;

/** The microphone and the speaker of one call. Make it in the click that starts the call. */
export class CallAudio {
  private readonly player = new PcmPlayer();
  private readonly context = this.player.context;
  private readonly hears = this.context.createAnalyser();
  private readonly speaks = this.context.createAnalyser();
  private readonly wave = new Float32Array(this.hears.fftSize);
  private parts: { itemId: string; startsAt: number; length: number }[] = [];
  private stream: MediaStream | null = null;
  private closed = false;

  constructor() {
    this.speaks.connect(this.context.destination);
    this.player.output = this.speaks;
  }

  /** Opens the microphone. Does nothing but let go of it again once the call is over. */
  async listen(onSound: (pcm: Uint8Array) => void, onLost: () => void): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.stream = stream;
    if (this.closed) return this.release();
    for (const track of stream.getTracks()) track.onended = onLost;
    await this.context.audioWorklet.addModule(captureUrl);
    if (this.closed) return;
    const capture = new AudioWorkletNode(this.context, 'call-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => onSound(new Uint8Array(event.data));
    const source = this.context.createMediaStreamSource(stream);
    source.connect(this.hears);
    source.connect(capture);
    // It stays silent, but some browsers only run what leads to the speaker.
    capture.connect(this.context.destination);
  }

  setMuted(muted: boolean): void {
    for (const track of this.stream?.getTracks() ?? []) track.enabled = !muted;
  }

  play(itemId: string, pcm: Uint8Array, sampleRate: number): void {
    const part = this.player.enqueue(pcm, sampleRate);
    if (part) this.parts.push({ itemId, ...part });
  }

  playedAll(): Promise<void> {
    return this.player.playedDownTo(0);
  }

  /** Falls silent and tells how far it came. */
  hush(): PlaybackPosition | null {
    const now = this.context.currentTime;
    const started = this.parts.filter((part) => part.startsAt < now);
    const itemId = started.at(-1)?.itemId;
    const seconds = started
      .filter((part) => part.itemId === itemId)
      .reduce((sum, part) => sum + Math.min(part.length, now - part.startsAt), 0);
    this.parts = [];
    this.player.clear();
    return itemId === undefined ? null : { itemId, playedMs: Math.round(seconds * 1_000) };
  }

  cue(kind: keyof typeof CUES): void {
    if (this.closed) return;
    CUES[kind].forEach((pitch, index) => {
      const startsAt = this.context.currentTime + index * NOTE_S;
      const note = this.context.createOscillator();
      const volume = this.context.createGain();
      note.frequency.value = pitch;
      volume.gain.setValueAtTime(0.06, startsAt);
      volume.gain.exponentialRampToValueAtTime(0.001, startsAt + NOTE_S);
      note.connect(volume).connect(this.context.destination);
      note.start(startsAt);
      note.stop(startsAt + NOTE_S);
    });
  }

  /** From 0 to 1, how loud you or the computer are right now. */
  level(speaking: boolean): number {
    if (this.closed) return 0;
    (speaking ? this.speaks : this.hears).getFloatTimeDomainData(this.wave);
    const power = this.wave.reduce((sum, value) => sum + value * value, 0) / this.wave.length;
    return Math.min(1, Math.sqrt(power) * 3.8);
  }

  close(): void {
    this.closed = true;
    this.release();
    this.player.close();
  }

  private release(): void {
    for (const track of this.stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    this.stream = null;
  }
}
