/// <reference path="./worklet-env.d.ts" />
// Mixes decoded voice of all speakers. Each speaker has a queue that starts playing once
// `jitter` ms are buffered (absorbs network jitter), and re-buffers after running dry.
import { BLEND, HISTORY, conceal, shorten } from './stretch.ts';

interface Speaker {
  chunks: Float32Array[];
  offset: number;     // read position in chunks[0]
  queued: number;     // samples waiting
  playing: boolean;
  ending: boolean;    // the transmission is over: play what is left, without waiting for more
  gain: number;
  dryAt: number;      // clock when the queue last ran empty, -1 while playing
  pushedAt: number;   // clock when audio last came
  history: Float32Array;  // the last samples that came, to cover a lost packet
  least: number;      // shortest queue in the current window
  excess: number;     // samples of delay to take out
  trimAt: number;     // clock of the last one taken out
}

const KNEE = 0.8;
// Straight up to the knee, then bent towards 1 without a jump, so loud voices do not distort harshly
const limit = (v: number) => {
  const a = Math.abs(v);
  return a <= KNEE ? v : Math.sign(v) * (KNEE + (1 - KNEE) * Math.tanh((a - KNEE) / (1 - KNEE)));
};

class PlaybackProcessor extends AudioWorkletProcessor {
  private speakers = new Map<number, Speaker>();
  private base = Math.round(sampleRate * 0.06);   // the chosen buffer
  private jitter = this.base;                        // grows after underruns, decays while smooth
  private sinceUnderrun = 0;
  private clock = 0;                                // samples processed
  private maxQueue = Math.round(sampleRate * 0.4);
  private gains = new Map<number, number>();
  // The output volume is applied here, before the limit, so raising it cannot clip either
  private volume = 1;
  private volumeNow = 1;
  private sinceWindow = 0;

  constructor() {
    super();
    this.port.onmessage = e => {
      const m = e.data;
      if (m.pcm) this.push(m.session, m.pcm, m.gap ?? 0);
      else if (m.volume !== undefined) this.volume = m.volume;
      else if (m.gain !== undefined) {
        this.gains.set(m.session, m.gain);
        const s = this.speakers.get(m.session);
        if (s) s.gain = m.gain;
      } else if (m.jitterMs !== undefined) {
        this.base = Math.round(sampleRate * m.jitterMs / 1000);
        // A network that needs more keeps what the buffer has grown to; the slider sets it anew
        this.jitter = m.network ? Math.max(this.jitter, this.base) : this.base;
      }
      else if (m.end !== undefined) {
        const s = this.speakers.get(m.end);
        if (s) this.finish(s);
      }
      else if (m.drop !== undefined) this.speakers.delete(m.drop);
      else if (m.clear) this.speakers.clear();
    };
  }

  private finish(s: Speaker) {
    s.ending = true;
    s.dryAt = -1;
    if (s.queued) s.playing = true;
  }

  private push(session: number, pcm: Float32Array, gap: number) {
    let s = this.speakers.get(session);
    if (!s) {
      s = { chunks: [], offset: 0, queued: 0, playing: false, ending: false, gain: this.gains.get(session) ?? 1, dryAt: -1,
        pushedAt: 0, history: new Float32Array(HISTORY), least: Infinity, excess: 0, trimAt: 0 };
      this.speakers.set(session, s);
    }
    s.ending = false;
    s.pushedAt = this.clock;
    // Audio again soon after running dry is an underrun; a longer gap is the speaker pausing
    if (!s.playing && s.dryAt >= 0 && this.clock - s.dryAt < sampleRate * 0.3) {
      // Never below the chosen buffer, which may be larger than what this grows to
      this.jitter = Math.max(this.jitter, Math.min(Math.round(sampleRate * 0.24), this.jitter + Math.round(sampleRate * 0.03)));
      this.sinceUnderrun = 0;
      this.port.postMessage({ underrun: true });
    }
    s.dryAt = -1;
    // A lost packet is covered only while there is something to join it to; the pause was heard otherwise
    if (gap && s.queued) {
      const cover = conceal(s.history, gap + BLEND);
      s.chunks.push(cover.subarray(0, gap));
      s.queued += gap;
      for (let i = 0; i < Math.min(BLEND, pcm.length); i++) pcm[i] = cover[gap + i] * (1 - i / BLEND) + pcm[i] * i / BLEND;
    }
    s.chunks.push(pcm);
    s.queued += pcm.length;
    if (pcm.length >= HISTORY) s.history.set(pcm.subarray(pcm.length - HISTORY));
    else { s.history.copyWithin(0, pcm.length); s.history.set(pcm, HISTORY - pcm.length); }
    // Too far behind (e.g. after a stall): drop the oldest audio to catch up
    while (s.queued > this.maxQueue && s.chunks.length > 1) {
      const c = s.chunks.shift()!;
      s.queued -= c.length - s.offset;
      s.offset = 0;
    }
    if (!s.playing && s.queued >= this.jitter) s.playing = true;
  }

  // Takes one period of the voice out of what waits
  private trim(s: Speaker) {
    const head = new Float32Array(HISTORY);
    let filled = 0;
    while (filled < HISTORY) {
      const part = s.chunks[0].subarray(s.offset, s.offset + HISTORY - filled);
      head.set(part, filled);
      filled += part.length;
      s.offset += part.length;
      if (s.offset === s.chunks[0].length) { s.chunks.shift(); s.offset = 0; }
    }
    const short = shorten(head);
    if (s.offset) { s.chunks[0] = s.chunks[0].subarray(s.offset); s.offset = 0; }
    s.chunks.unshift(short);
    s.queued -= HISTORY - short.length;
    s.excess -= HISTORY - short.length;
    s.trimAt = this.clock;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const n = out[0].length;
    const mix = out[0];
    mix.fill(0);
    for (const s of this.speakers.values()) {
      if (!s.playing) {
        // The end of a transmission can get lost: nothing came for longer than any buffer lasts
        if (s.queued && this.clock - s.pushedAt > sampleRate * 0.3) this.finish(s);
        if (!s.playing) continue;
      }
      if (s.excess > 0 && s.queued > this.jitter + HISTORY && this.clock - s.trimAt > sampleRate * 0.1) this.trim(s);
      let i = 0;
      while (i < n && s.chunks.length) {
        const c = s.chunks[0];
        const take = Math.min(n - i, c.length - s.offset);
        for (let k = 0; k < take; k++) mix[i + k] += c[s.offset + k] * s.gain;
        i += take;
        s.offset += take;
        s.queued -= take;
        if (s.offset === c.length) { s.chunks.shift(); s.offset = 0; }
      }
      s.least = Math.min(s.least, s.queued);
      if (!s.chunks.length) {
        // Ran dry: buffer again before resuming (push() widens the buffer if audio follows at once)
        s.playing = false;
        s.dryAt = s.ending ? -1 : this.clock + i;
        s.excess = 0;
      }
    }
    const step = (this.volume - this.volumeNow) / n;
    for (let i = 0; i < n; i++) mix[i] = limit(mix[i] * (this.volumeNow += step));
    this.volumeNow = this.volume;
    for (let ch = 1; ch < out.length; ch++) out[ch].set(mix);

    this.clock += n;
    // Ten smooth seconds give back 10 ms
    this.sinceUnderrun += n;
    if (this.sinceUnderrun >= sampleRate * 10 && this.jitter > this.base) {
      this.jitter = Math.max(this.base, this.jitter - Math.round(sampleRate * 0.01));
      this.sinceUnderrun = 0;
    }

    // Audio that waited well beyond the buffer for two whole seconds is only delay
    this.sinceWindow += n;
    if (this.sinceWindow >= sampleRate * 2) {
      this.sinceWindow = 0;
      for (const s of this.speakers.values()) {
        const over = s.least - this.jitter;
        s.excess = s.playing && over > sampleRate * 0.06 && over < Infinity ? over : 0;
        s.least = Infinity;
      }
    }
    return true;
  }
}

registerProcessor('mumh5-playback', PlaybackProcessor);
