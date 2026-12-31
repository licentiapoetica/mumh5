// An open microphone that gives exact digital silence. Mostly nothing is wrong: a noise gate or filter
// in the headset, its driver or the system, a mute button, or a quiet room in 16 bits. The samples do
// not tell these from a capture that lost its device, so silence is never called a fault here.
// What tells them apart is how it ends. Normal silence ends by itself when somebody talks. A lost
// capture (earbuds taken out and put back, for one) gives sound again only when the microphone is
// opened anew. So that is tried, each time later than the last, until the silence of this microphone
// has ended by itself. From then on it takes a reason: suspect(), or a sign of a fault.

const SILENT_MS = 5000;
// After 5, 20, 80 and 320 s of silence, then every 320 s
const TRIES = 4, LONGER = 4;
// The waits start over only this long after the last try. Opening a Bluetooth microphone can itself
// change the devices, or give a moment of sound.
const CALM_MS = 60_000;

export class MicSilence {
  private since: number | null = null;   // first silent frame since the last sound or opening
  private told = false;
  private tries = 0;
  private triedAt = -Infinity;
  private endsByItself = false;
  private suspected = false;
  private mic = '';

  // Silent for long enough to say so; stays while the microphone is opened again
  get silent(): boolean { return this.told; }

  // One capture frame. NaN, the level of samples that are not a number, is not more than 0 either.
  // faint: so quiet that the browser may have made the sound itself, which does not end a silence.
  frame(rms: number, now: number, faint = false): void {
    if (rms > 0) {
      if (faint && this.told) return;
      if (this.since !== null && now - this.since >= SILENT_MS) this.endsByItself = true;
      this.since = null;
      this.told = this.suspected = false;
      this.calm(now);
      return;
    }
    this.since ??= now;
    if (now - this.since >= SILENT_MS) this.told = true;
  }

  // Whether opening the microphone again is worth a try now. sign: the browser shows that it has a fault.
  due(now: number, sign: boolean): boolean {
    return this.since !== null && now - this.since >= SILENT_MS * LONGER ** Math.min(this.tries, TRIES - 1) &&
      // Opening it can itself give the next reason (see CALM_MS), so for one the tries end
      (sign || !this.endsByItself || (this.suspected && this.tries < TRIES));
  }

  // The next wait counts from here, or from the opening that follows
  tried(now: number): void {
    this.tries++;
    // The silence was long enough, though the frame that would tell may come only after this
    this.told = true;
    this.since = this.triedAt = now;
  }

  opened(mic: string, now: number): void {
    this.since = null;
    this.suspected = false;
    if (mic === this.mic) return;
    this.mic = mic;
    this.endsByItself = false;
    this.calm(now);
  }

  // A reason to look once more, whatever this microphone does by itself: devices changed, the audio was
  // interrupted, the computer slept, you unmuted or came back. Counted from here, so that the system can
  // settle first.
  suspect(now: number): void {
    this.suspected = true;
    this.since = null;
    this.calm(now);
  }

  // Muted: silence does not matter. Muting and unmuting is also what people try when nobody hears
  // them, so the waits start over at once.
  restart(): void {
    this.since = null;
    this.told = false;
    this.tries = 0;
  }

  private calm(now: number): void {
    if (now - this.triedAt > CALM_MS) this.tries = 0;
  }
}
