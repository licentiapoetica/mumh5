/// <reference path="./worklet-env.d.ts" />
// Sends the microphone to the noise model (denoise.worker.ts) in 10 ms frames and plays what comes back.
// It never waits: what is not there in time is a short gap in the microphone, never in what you hear.

const FRAME = 480;
const RING = 32768;
// Room for a slow answer, on top of what the audio context takes at once. Grows when it was not enough.
const MARGIN = FRAME;
const MAX_MARGIN = 4800;
// Half a second without an answer: the model does not keep up at all
const MAX_PENDING = 50;
// The model's output lags its input by this many frames (look-ahead and window overlap, measured).
// After a pause these frames still hold audio from before it, so they are dropped.
const DELAY_FRAMES = 4;

interface Frame { run: number; pcm: Float32Array<ArrayBuffer> }

class DenoiseProcessor extends AudioWorkletProcessor {
  private model: MessagePort | null = null;
  private closed = false;
  // While nothing of the microphone is sent (muted or deafened), the model is the largest idle cost
  // of a connection; the signal then passes unfiltered
  private paused = false;
  private stuck = false;
  private frame: Float32Array<ArrayBuffer> = new Float32Array(FRAME);
  private fill = 0;
  private spare: Float32Array<ArrayBuffer>[] = [];
  private run = 0;           // answers to frames from before a reset are dropped
  private pending = 0;
  private stale = 0;
  private ring = new Float32Array(RING);
  private readPos = 0;
  private queued = 0;
  private started = false;
  private burst: number;
  private margin = MARGIN;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    // The context's own buffer, in samples: that much is taken before an answer can arrive
    this.burst = Math.min(8192, Math.max(FRAME, options.processorOptions?.burst || 0));
    this.port.onmessage = e => {
      if (e.data?.close) {
        this.closed = true;
        this.model?.close();
      } else if (e.data?.model) {
        this.model = e.data.model as MessagePort;
        this.model.onmessage = ({ data }: MessageEvent<Frame>) => this.receive(data);
      } else if (e.data?.paused !== undefined && e.data.paused !== this.paused) {
        this.paused = e.data.paused;
        this.stuck = false;
        this.reset();
        if (!this.paused) this.stale = DELAY_FRAMES;
      }
    };
  }

  // What has to wait before it plays
  private get target(): number { return this.burst + 128 + this.margin; }

  private reset(): void {
    this.run++;
    this.fill = this.pending = this.readPos = this.queued = 0;
    this.started = false;
  }

  private drop(samples: number): void {
    this.readPos = (this.readPos + samples) % RING;
    this.queued -= samples;
  }

  private send(): void {
    const pcm = this.frame;
    this.frame = this.spare.pop() ?? new Float32Array(FRAME);
    this.fill = 0;
    this.pending++;
    this.model!.postMessage({ run: this.run, pcm }, [pcm.buffer]);
    if (this.pending < MAX_PENDING) return;
    this.stuck = true;
    this.reset();
    this.port.postMessage({ overloaded: true });
  }

  private receive({ run, pcm }: Frame): void {
    if (run === this.run) {
      this.pending--;
      if (this.stale > 0) { this.stale--; pcm.fill(0); }
      let pos = (this.readPos + this.queued) % RING;
      for (let i = 0; i < pcm.length; i++) {
        this.ring[pos] = pcm[i];
        pos = (pos + 1) % RING;
      }
      this.queued += pcm.length;
      // Answers that came late, all at once: only the newest are worth playing
      if (this.queued > this.target + 3 * FRAME) this.drop(this.queued - this.target);
    }
    if (this.spare.length < 8) this.spare.push(pcm);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.closed) return false;
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return true;
    // No microphone connected: start clean when it comes back
    if (!input) { this.reset(); return true; }
    if (!this.model || this.paused || this.stuck) { output.set(input); return true; }

    for (let i = 0; i < input.length && !this.stuck; i++) {
      // One sample that is not a number would spoil the model's state for good
      const v = input[i];
      this.frame[this.fill++] = Number.isFinite(v) ? v : 0;
      if (this.fill === FRAME) this.send();
    }
    if (this.stuck) { output.set(input); return true; }

    if (!this.started && this.queued >= this.target) {
      this.started = true;
      this.drop(this.queued - this.target);
    }
    if (!this.started) return true;
    if (this.queued < output.length) {
      this.started = false;
      this.margin = Math.min(MAX_MARGIN, this.margin + FRAME);
      return true;
    }
    for (let i = 0; i < output.length; i++) output[i] = this.ring[(this.readPos + i) % RING];
    this.drop(output.length);
    return true;
  }
}

registerProcessor('mumh5-denoise', DenoiseProcessor);

export {};
