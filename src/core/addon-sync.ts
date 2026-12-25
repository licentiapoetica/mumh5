// Keeps an add-on's player where the media server's clock is, and tells the media server how it
// gets on. Asked twice a second; everything it does is a message to the add-on or a report.
import type { AddonState, ToAddon } from './addon.ts';

export interface Wanted {
  item: string;
  key: string;
  status: 'playing' | 'paused' | 'buffering' | 'stopped';
  position: number;
  duration: number | null;
  live: boolean;
}
export type Report = { ready?: true; duration?: number; live?: true; failed?: true };

const NO_ANSWER = 20000;  // an add-on that says nothing about a title for so long does not work
const PUSH = 1500;        // between two tries of the same

export class AddonSync {
  private readonly send: (m: ToAddon) => void;
  private readonly report: (item: string, r: Report) => void;
  /** The current title does not play here */
  failed = false;
  private readonly onFailed: (failed: boolean) => void;
  private readonly follower = new Follower();
  private item = '';
  private state: (AddonState & { at: number }) | null = null;
  private asked = 0;
  private playing = false;
  private pushed = -Infinity;
  private readyAt = -Infinity;
  private owesReady = true;
  private endedAt = -Infinity;
  private told: { duration: number; live: boolean } = { duration: 0, live: false };

  constructor(send: (m: ToAddon) => void, report: (item: string, r: Report) => void, onFailed: (failed: boolean) => void) {
    this.send = send;
    this.report = report;
    this.onFailed = onFailed;
  }

  /** A new page: the title has to be loaded again. */
  restart(): void { this.item = ''; }

  heard(m: AddonState, now: number): void {
    if (m.item !== this.item) return;
    if (m.state === 'ended' && this.state?.state !== 'ended') this.endedAt = now;
    this.state = { ...m, at: now };
    // It may get there after all
    if (this.failed && m.state === 'playing') this.fail(false);
  }

  gaveUp(item: string): void { if (item === this.item && !this.failed) { this.fail(true); this.report(item, { failed: true }); } }

  private fail(failed: boolean): void { this.failed = failed; this.onFailed(failed); }

  step(w: Wanted, now: number): void {
    const playing = w.status !== 'paused';
    if (w.item !== this.item) {
      this.item = w.item;
      this.state = null;
      this.asked = this.pushed = now;
      this.playing = playing;
      this.readyAt = this.endedAt = -Infinity;
      this.owesReady = true;
      this.told = { duration: 0, live: false };
      this.follower.reset();
      this.fail(false);
      this.send({ type: 'load', item: w.item, key: w.key, position: w.position, duration: w.duration, live: w.live, playing });
      return;
    }
    if (this.failed) return;
    const s = this.state;
    if (!s) { if (now - this.asked > NO_ANSWER) this.gaveUp(w.item); return; }

    if (s.duration && !s.live && Math.abs(s.duration - (w.duration ?? 0)) > 1 && Math.abs(s.duration - this.told.duration) > 1) {
      this.told.duration = s.duration;
      this.report(w.item, { duration: s.duration });
    }
    // Over where the channel is, without ever naming a length: what was played is the length
    if (s.state === 'ended' && !s.live && !w.live && !w.duration && !s.duration && s.time > 0 && Math.abs(s.time - w.position) < 3 && !this.told.duration) {
      this.told.duration = s.time;
      this.report(w.item, { duration: s.time });
    }
    if (s.live && !w.live && !this.told.live) { this.told.live = true; this.report(w.item, { live: true }); }

    const changed = playing !== this.playing;
    this.playing = playing;
    if (changed) { this.pushed = now; this.follower.reset(); this.send({ type: playing ? 'play' : 'pause' }); return; }
    const again = now - this.pushed > PUSH;
    const actual = s.state === 'playing' ? s.time + (now - s.at) / 1000 : s.time;
    const seekable = !s.live && !w.live && !s.busy;

    if (!playing) {
      if (s.state === 'playing' || s.state === 'loading') { if (again) { this.pushed = now; this.send({ type: 'pause' }); } }
      else if (seekable && Math.abs(w.position - s.time) > 1 && again) { this.pushed = now; this.send({ type: 'seek', position: w.position }); }
      return;
    }
    if (s.state === 'loading' || s.busy) return;
    if (s.state !== 'playing') {
      // Without a known length the end is news to the media server, which then goes on
      const over = !w.live && (w.duration ? w.position >= w.duration - 1 : s.state === 'ended' && now - this.endedAt < 5000);
      if (over || !again) return;
      this.pushed = now;
      if (seekable && Math.abs(w.position - s.time) > 0.5) { this.follower.reset(); this.send({ type: 'seek', position: w.position }); }
      this.send({ type: 'play' });
      return;
    }
    const waits = w.status === 'buffering';
    if (seekable) {
      const to = this.follower.step(w.position, actual, now, !waits);
      if (to != null) { this.send({ type: 'seek', position: to }); return; }
      if (Math.abs(actual - w.position) > 3) return;
    }
    // The clock starts with the first player that is there. One that comes later says so once, or a
    // title without a length would count as played by nobody
    if (waits ? now - this.readyAt > 700 : this.owesReady) { this.readyAt = now; this.report(w.item, { ready: true }); }
    this.owesReady = waits;
  }
}

const CLOSE = 0.15;       // what is aimed for after a jump, with at most TRIES further ones
const TRIES = 2;
const NEAR = 0.35;        // later only more than this is corrected: every jump is heard
const FAR = 3;
const SETTLE = 2000;      // a jump needs this long before it can be judged
const PATIENCE = 6000;
const REST = 8000;        // the longest wait after jumps that lead nowhere

/** When to jump, and how far ahead to aim so that the time a jump takes is made up for. */
export class Follower {
  private off = 0;
  private jumped = -Infinity;
  private judged = true;
  private tries = TRIES;
  private wait = SETTLE;
  private lead = 0.15;
  private last: { target: number; now: number } | null = null;

  reset(): void { this.off = 0; this.jumped = -Infinity; this.judged = true; this.tries = TRIES; this.wait = SETTLE; this.last = null; }

  /** Called twice a second while playing; where to jump to, or null to leave it. `running`: the
   *  channel's clock runs, it does not wait for the players. */
  step(target: number, actual: number, now: number, running = true): number | null {
    // Someone moved the position for everyone: what was measured before no longer counts
    if (this.last) {
      const passed = target - this.last.target;
      if (passed < -1 || passed > (now - this.last.now) / 1000 + 1) this.reset();
    }
    this.last = { target, now };
    const behind = target - actual;
    const since = now - this.jumped;
    if (since < this.wait) return null;
    // Still far after a jump: the player does not follow right now, so it is asked less and less often
    this.wait = Math.abs(behind) < FAR ? SETTLE : Math.min(REST, this.jumped === -Infinity ? SETTLE : this.wait * 2);
    if (!running) return Math.abs(behind) < FAR ? null : this.jump(target, now, false);
    if (!this.judged) {
      this.judged = true;
      if (Math.abs(behind) < FAR) this.lead = Math.min(2, Math.max(0, this.lead + behind));
    }
    const fine = this.tries > 0;
    this.off = Math.abs(behind) > (fine ? CLOSE : NEAR) ? this.off + 1 : 0;
    if (Math.abs(behind) < FAR && (this.off < 3 || (!fine && since < PATIENCE))) return null;
    if (Math.abs(behind) < FAR && fine) this.tries--;
    return this.jump(target, now, true);
  }

  private jump(target: number, now: number, running: boolean): number {
    this.off = 0;
    this.jumped = now;
    // Before the clock runs there is nothing to learn about the time a jump takes
    this.judged = !running;
    return Math.max(0, target + (running ? this.lead : 0));
  }
}
