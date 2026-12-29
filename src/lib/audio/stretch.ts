// Small repairs on speech at 48 kHz: covering a lost packet and catching up after a stall, both by
// whole periods of the voice, so neither clicks.

const MIN_LAG = 120;           // 400 Hz
const MAX_LAG = 720;           // 67 Hz
const WINDOW = 480;
export const HISTORY = WINDOW + MAX_LAG;
export const BLEND = 120;      // samples over which covered audio passes into real audio
const FADE = 2880;             // a gap fades out over 60 ms

// The distance at which the signal repeats itself best, at the start or the end of `x`
function period(x: Float32Array, atEnd: boolean): number {
  const score = (lag: number, step: number) => {
    const a = atEnd ? x.length - WINDOW - lag : 0;
    let cross = 0, ea = 0, eb = 0;
    for (let i = 0; i < WINDOW; i += step) {
      const p = x[a + i], q = x[a + i + lag];
      cross += p * q; ea += p * p; eb += q * q;
    }
    return cross / Math.sqrt(ea * eb + 1e-12);
  };
  let best = MIN_LAG, top = -Infinity;
  for (let lag = MIN_LAG; lag <= MAX_LAG; lag += 4) { const s = score(lag, 4); if (s > top) { top = s; best = lag; } }
  const middle = best;
  top = -Infinity;
  for (let lag = Math.max(MIN_LAG, middle - 3); lag <= Math.min(MAX_LAG, middle + 3); lag++) { const s = score(lag, 1); if (s > top) { top = s; best = lag; } }
  return best;
}

// `samples` more after `history` (its last HISTORY samples), fading out
export function conceal(history: Float32Array, samples: number): Float32Array {
  const lag = period(history, true), from = history.length - lag;
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) out[i] = history[from + i % lag] * Math.max(0, 1 - i / FADE);
  return out;
}

// HISTORY samples made one period shorter
export function shorten(x: Float32Array): Float32Array {
  const lag = period(x, false);
  const out = new Float32Array(x.length - lag);
  for (let i = 0; i < out.length; i++) {
    const t = Math.min(1, i / WINDOW);
    out[i] = x[i] * (1 - t) + x[i + lag] * t;
  }
  return out;
}
