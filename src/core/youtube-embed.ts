// YouTube's embedded player, spoken to by messages as its own script does, and the decisions that
// keep it at the position the media server names. Loading that script would mean running Google's
// code in our page; this way it stays inside its frame.
export const YT_ORIGIN = 'https://www.youtube-nocookie.com';
export const YT = { unstarted: -1, ended: 0, playing: 1, paused: 2, buffering: 3, cued: 5 } as const;

/** Far past the end of any live stream: the player goes to its live position then. */
export const LIVE_EDGE = 1e9;

/** The name of the channel player's frame, by which player plugins know it from other YouTube frames. */
export const PLAYER_FRAME = 'mumh5-channel-player';

export function embedUrl(video: string, start: number, origin: string): string {
  const q = new URLSearchParams({
    enablejsapi: '1', autoplay: '1', rel: '0', playsinline: '1', start: String(Math.max(0, Math.floor(start)))
  });
  // The desktop app's page is a file and has no origin to name
  if (/^https?:/.test(origin)) q.set('origin', origin);
  return `${YT_ORIGIN}/embed/${encodeURIComponent(video)}?${q}`;
}

export const command = (func: string, ...args: unknown[]): string => JSON.stringify({ event: 'command', func, args, id: 1, channel: 'widget' });
export const LISTENING = JSON.stringify({ event: 'listening', id: 1, channel: 'widget' });

export interface PlayerInfo { state?: number; time?: number; duration?: number; video?: string; live?: boolean; error?: number; rate?: number; atLive?: boolean }

/** What a message from the frame says, or null when it is something else. */
export function readMessage(data: unknown): PlayerInfo | null {
  if (typeof data !== 'string' || data.length > 200_000) return null;
  let m: any;
  try { m = JSON.parse(data); } catch { return null; }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (m?.event === 'onError') return { error: num(m.info) ?? 5 };
  if (m?.event === 'onStateChange') return { state: num(m.info) };
  if ((m?.event !== 'infoDelivery' && m?.event !== 'initialDelivery') || !m.info || typeof m.info !== 'object') return null;
  const i = m.info;
  const about = i.videoData && typeof i.videoData === 'object' ? i.videoData : null;
  const head = i.progressState && typeof i.progressState === 'object' ? i.progressState.isAtLiveHead : undefined;
  return {
    state: num(i.playerState), time: num(i.currentTime), rate: num(i.playbackRate), duration: num(i.duration) || undefined,
    video: typeof about?.video_id === 'string' && about.video_id ? about.video_id : undefined, live: about ? about.isLive === true : undefined,
    atLive: typeof head === 'boolean' ? head : undefined
  };
}

/** Longer than ads take, in milliseconds. */
export const AD_TIME = 90000;

/** Whether a length the player names is the title's. The media server ends the title for everyone by
 *  it, and an ad may name its own: so one that is short, or shorter than the one known, counts only
 *  once it stood for longer than ads take, or when a title of unknown length has ended.
 *  Lengths in seconds, `known` 0 when nobody named one yet; `steady`: since when it is the same, in
 *  milliseconds; `running`: its time moves. */
export function lengthCounts(length: number, known: number, state: number, steady: number, running: boolean): boolean {
  if (state === YT.ended) return !known;
  if (state !== YT.playing || !running) return false;
  return steady > (length < known || length * 1000 < AD_TIME ? AD_TIME : 2000);
}

const CLOSE = 0.15;       // what is aimed for after a jump, with at most TRIES further ones
const TRIES = 2;
const NEAR = 0.35;        // later only more than this is corrected: every jump is heard
const FAR = 3;
const SETTLE = 2000;      // a jump needs this long before it can be judged
const PATIENCE = 6000;
const REST = 8000;        // the longest wait after jumps that lead nowhere, as during an ad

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
