/* global AudioWorkletProcessor, registerProcessor, sampleRate */

const RATE = 16_000;
/** 80 ms, what a computer gets in one go from a phone as well. */
const PIECE = 1_280;

/** Turns what the microphone hears into 16-bit mono sound at the rate voice models listen at. */
class CallCapture extends AudioWorkletProcessor {
  ratio = sampleRate / RATE;
  left = this.ratio;
  sum = 0;
  piece = new Int16Array(PIECE);
  filled = 0;

  process([input]) {
    for (const sample of input[0] ?? []) {
      // Each sample that leaves is the average of the ones it stands for.
      let share = 1;
      while (share > 1e-9) {
        const part = Math.min(share, this.left);
        this.sum += sample * part;
        this.left -= part;
        share -= part;
        if (this.left > 1e-9) continue;
        const value = Math.max(-1, Math.min(1, this.sum / this.ratio));
        this.piece[this.filled++] = Math.round(value * 32_767);
        this.sum = 0;
        this.left = this.ratio;
        if (this.filled < PIECE) continue;
        this.port.postMessage(this.piece.buffer, [this.piece.buffer]);
        this.piece = new Int16Array(PIECE);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('call-capture', CallCapture);
