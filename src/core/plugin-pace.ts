// Murmur limits plugin data per sender with a leaky bucket (measured: a burst of 15, then 4 a
// second) and drops whatever does not fit without telling anyone. Its bucket restarts its timer
// only when at least one whole message has leaked and throws away the rest of that time, so how
// much it lets through depends on when messages arrive. Counting the leak from our own last
// message, less a margin for network jitter, never counts more than the server did, whatever the
// spacing; the burst stays a few under the server's for the same reason.
export const PLUGIN_BURST = 12;
export const PLUGIN_RATE = 4;
const MARGIN_MS = 250;
// A full bucket waits until several have leaked, so each wait does not throw away a remainder
const BATCH = 4;

export class PluginPace {
  private level = 0;
  private last = 0;

  private levelAt(now: number): number {
    const leaked = Math.floor(Math.max(0, now - this.last - MARGIN_MS) * PLUGIN_RATE / 1000);
    return Math.max(0, this.level - leaked);
  }

  /** How many may go now. */
  room(now: number): number {
    return Math.max(0, PLUGIN_BURST - this.levelAt(now));
  }

  sent(now: number): void {
    this.level = this.levelAt(now) + 1;
    this.last = now;
  }

  /** Milliseconds until the next `waiting` may go (up to a batch of them); 0 is now. */
  wait(now: number, waiting: number): number {
    const want = Math.min(Math.max(1, waiting), BATCH);
    if (this.levelAt(now) + want <= PLUGIN_BURST) return 0;
    // What has to leak, counted from the last message as levelAt counts it
    const leak = this.level + want - PLUGIN_BURST;
    return Math.max(0, this.last + MARGIN_MS + Math.ceil(leak * 1000 / PLUGIN_RATE) - now);
  }
}
