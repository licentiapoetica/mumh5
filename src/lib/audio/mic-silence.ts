// A microphone that is open but gives exact digital silence, or samples that are not a number.
// Seconds of exact zeros can mean the audio is lost somewhere: the track (a browser may keep it live
// and feed silence), the audio graph, or the noise model. Opening the microphone again renews only the
// first, so if that does not help the whole audio engine is restarted, which renews what a reload does.
// Many microphones give exact zeros whenever nobody speaks, though: a noise gate or filter in the
// headset, its driver, the system or the browser. So silence is called a fault only on a microphone
// known to have a noise floor. Any other gets each step once, since a restart interrupts the people
// you hear, and then only a note.

export const SILENT_MS = 5000;
// Sound without a single silent frame for this long shows a noise floor; speech through a gate has pauses
export const STEADY_MS = 30_000;
// About -80 dB. Less can round to zeros in a quieter moment.
const FLOOR = 1e-4;
// Sound this soon after opening the microphone again means that it helped
const HELPED_MS = 1000;

// stuck: a fault nothing here can fix. quiet: silent, which may be normal for this microphone.
export type SilenceReport = 'reopen' | 'rebuild' | 'stuck' | 'quiet' | 'back';

export class MicSilence {
  private since: number | null = null;     // first frame of silence, null while there is sound
  private steadySince: number | null = null;
  private steady = false;    // has a noise floor
  private tries = 0;         // steps taken, until one helped or the noise floor shows
  private acted = false;     // a step or report during this silence
  private told = false;      // stuck or quiet was reported
  private fresh = false;     // no frame yet since the microphone opened
  private openedAt = -Infinity;
  private mic: string | null = null;

  // One capture frame; says what to do, if anything. NaN fails the test for sound, so it counts as silence.
  frame(rms: number, now: number): SilenceReport | null {
    if (this.fresh) { this.fresh = false; this.openedAt = now; }
    if (rms > 0) return this.sound(rms, now);
    this.steadySince = null;
    this.since ??= now;
    if (this.told || now - this.since < SILENT_MS) return null;
    this.acted = true;
    if (this.tries < 2) {
      this.since = null;
      return this.tries++ ? 'rebuild' : 'reopen';
    }
    this.told = true;
    // No gate gives samples that are not a number
    return this.steady || Number.isNaN(rms) ? 'stuck' : 'quiet';
  }

  private sound(rms: number, now: number): SilenceReport | null {
    const acted = this.acted;
    if (acted && now - this.openedAt <= HELPED_MS) this.tries = 0;
    // It ended by itself, as with a gate: the noise floor has to show again
    else if (acted) this.steady = false;
    this.since = null;
    this.acted = this.told = false;
    if (rms < FLOOR) this.steadySince = null;
    else {
      this.steadySince ??= now;
      if (now - this.steadySince >= STEADY_MS) { this.steady = true; this.tries = 0; }
    }
    return acted ? 'back' : null;
  }

  // A microphone opened: its silence counts from its own first frame. mic names the device and its
  // processing; what is known about another one says nothing about this one.
  opened(mic: string): void {
    this.since = this.steadySince = null;
    this.fresh = true;
    if (this.mic !== null && this.mic !== mic) {
      this.steady = this.told = false;
      this.tries = 0;
    }
    this.mic = mic;
  }

  // Silence did not matter for a while (muted, page hidden): the count starts over, what is known stays
  restart(): void {
    this.since = this.steadySince = null;
    this.acted = this.told = false;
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
