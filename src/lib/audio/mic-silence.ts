// A microphone that is open but gives exact digital silence. A real microphone always has some
// noise, even in a quiet room, so seconds of exact zeros mean its source is gone. A browser may keep
// such a track live (no ended or mute event) and feed silence, so frames keep coming.
// A hardware mute switch or a source muted in the system mixer also gives zeros, which a new
// request cannot fix, so it asks for the microphone again only once per silence.

export const SILENT_MS = 5000;

export type SilenceReport = 'reopen' | 'stuck' | 'back';

export class MicSilence {
  private since: number | null = null;  // first frame of exact silence, null while there is sound
  private tries = 0;     // reopens during this silence
  private stuck = false;

  // One capture frame; says what to do, if anything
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
    if (!this.tries) {
      this.tries++;
      this.since = null;
      return 'reopen';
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
