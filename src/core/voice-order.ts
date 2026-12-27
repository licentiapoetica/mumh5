// Puts the voice packets of one speaker back in order. UDP may lose, delay or swap them. A packet
// that follows the last one passes at once; after a gap the packets wait a moment for the missing
// one, then go on and the gap is reported, so the player can cover it.
// Frame numbers count 10 ms. Some bots count them wrongly, so odd numbers must never silence anyone.

export interface Ordered<T> { item: T; frame: number; last: boolean; gap: number }  // gap: 10 ms frames lost before it

const MAX_HELD = 4;
const MAX_GAP = 10;          // a longer jump is a new start, not loss
const LATE = 20;             // so far behind at most is a late packet; further back the sender began anew
const IDLE_MS = 300;         // silence after which any number is a new start
const STRAGGLER_MS = 100;    // after the end, packets from before it may still arrive
const MAX_ODD = 3;           // gaps in a row before the numbers are taken for wrong

// The length of an Opus packet in 10 ms frames, from its first bytes (RFC 6716, 3.1 and 3.2)
export function opusFrames(packet: Uint8Array): number {
  if (!packet.length) return 0;
  const config = packet[0] >> 3, code = packet[0] & 3;
  const ms = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const count = code === 0 ? 1 : code < 3 ? 2 : (packet[1] ?? 1) & 0x3f;
  return ms * count / 10;
}

export class VoiceOrder<T> {
  private held: { item: T; frame: number; length: number; last: boolean }[] = [];
  private at = -1;           // frame number of the last packet passed on, -1 at a new start
  private next = 0;          // the number that would follow it
  private ended = false;
  private heardAt = -Infinity;
  private waitingSince = 0;
  private odd = 0;
  late = 0;                  // packets that came after they were given up: waiting longer would help

  push(item: T, frame: number, length: number, last: boolean, now: number, holdMs: number): Ordered<T>[] {
    const quiet = now - this.heardAt;
    const behind = this.at >= 0 && frame < this.at && this.at - frame <= LATE;
    if (!this.held.length && (quiet > IDLE_MS || (this.ended && !(behind && quiet < STRAGGLER_MS)))) this.at = -1;
    else if (behind) { this.odd = 0; this.late++; return []; }
    this.heardAt = now;
    // Far away in either direction: what waited goes first, then the new start
    const out: Ordered<T>[] = [];
    const newest = this.held.at(-1);
    if (this.at >= 0 && (frame < this.at || frame > (newest ? newest.frame + newest.length : this.next) + MAX_GAP)) {
      while (this.held.length) out.push(...this.release());
      this.at = -1;
    }
    if (!this.held.length) this.waitingSince = now;
    let i = this.held.length;
    while (i > 0 && this.held[i - 1].frame > frame) i--;
    this.held.splice(i, 0, { item, frame, length, last });
    out.push(...this.due(now, holdMs));
    return out;
  }

  // What may go on now; also called once the wait is over without another packet
  due(now: number, holdMs: number): Ordered<T>[] {
    const out: Ordered<T>[] = [];
    while (this.held.length) {
      const follows = this.at < 0 || this.held[0].frame <= this.next;
      if (!follows && this.odd < MAX_ODD && this.held.length < MAX_HELD && now - this.waitingSince < holdMs) break;
      out.push(...this.release());
      this.waitingSince = now;
    }
    return out;
  }

  get waiting(): boolean { return this.held.length > 0; }

  private release(): Ordered<T>[] {
    const p = this.held.shift()!;
    let gap = this.at < 0 ? 0 : Math.max(0, p.frame - this.next);
    if (!gap) this.odd = 0;
    else if (this.odd >= MAX_ODD) gap = 0;
    else this.odd++;
    this.at = p.frame;
    this.next = p.frame + p.length;
    this.ended = p.last;
    return [{ item: p.item, frame: p.frame, last: p.last, gap }];
  }
}
