// A microphone that is open but gives exact digital silence, or samples that are not a number.
// A real microphone always has some noise, even in a quiet room, so seconds of exact zeros mean
// the audio is lost somewhere: the track (a browser may keep it live and feed silence), the audio
// graph, or the noise model. Opening the microphone again renews only the first, so if that does
// not help the whole audio engine is restarted, which renews what a reload does.
// A hardware mute switch or a source muted in the system mixer also gives zeros, which nothing
// here can fix, so each step is taken once per silence.

export const SILENT_MS = 5000;

export type SilenceReport = 'reopen' | 'rebuild' | 'stuck' | 'back';

export class MicSilence {
  private since: number | null = null;  // first frame of silence, null while there is sound
  private tries = 0;     // steps taken during this silence
  private stuck = false;

  // One capture frame; says what to do, if anything. NaN fails the test for sound, so it counts as silence.
  frame(rms: number, now: number): SilenceReport | null {
    if (rms > 0) {
      const acted = this.tries > 0 || this.stuck;
      this.since = null;
      this.tries = 0;
      this.stuck = false;
      return acted ? 'back' : null;
    }
    this.since ??= now;
    if (now - this.since < SILENT_MS) return null;
    if (this.tries < 2) {
      this.since = null;
      return this.tries++ ? 'rebuild' : 'reopen';
    }
    if (this.stuck) return null;
    this.stuck = true;
    return 'stuck';
  }

  // A new microphone opened: its silence counts from its own first frame
  opened(): void {
    this.since = null;
  }
}

// What a block of samples holds, for the connection log
export function describeSamples(samples: Float32Array): string {
  let sum = 0;
  for (const v of samples) {
    if (!Number.isFinite(v)) return 'not a number';
    sum += v * v;
  }
  if (!sum) return 'zeros';
  return `audio at ${Math.round(10 * Math.log10(sum / samples.length))} dB`;
}
