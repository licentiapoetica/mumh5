// The last minutes of a stream's statistics, one line a second, recorded whether or not the
// statistics are open: a lag is over before anyone gets to copy the numbers.

export const HISTORY_LENGTH = 600;

// What the counters said at one reading; rates are the difference between two of them
export interface Counters { at: number; bytes: number; frames: number; lost: number; dropped: number }

export interface Sample {
  at: number;            // ms since 1970
  fps: number;
  kbit: number;
  size: string;
  rtt: number | null;    // ms
  // A stream we watch
  jitter: number | null; // ms
  lost: number;          // video packets since the line before
  dropped: number;       // frames since the line before
  // Our own stream
  lostShare: number | null; // percent, as the viewer reports it
  limit: string;         // what holds the encoder back
  capacity: number | null;  // kbit/s the connection is estimated to carry
}

type Stats = Pick<RTCStatsReport, 'values' | 'get'>;

export function readSample(report: Stats, own: boolean, before: Counters | null): { counters: Counters; sample: Sample | null } | null {
  const all = [...report.values()] as any[];
  const video = all.find(s => s.type === (own ? 'outbound-rtp' : 'inbound-rtp') && s.kind === 'video');
  if (!video) return null;
  const counters: Counters = {
    at: video.timestamp,
    bytes: (own ? video.bytesSent : video.bytesReceived) ?? 0,
    // Counted rather than taken from framesPerSecond, which can be missing while nothing arrives
    frames: (own ? video.framesEncoded : video.framesDecoded) ?? 0,
    lost: video.packetsLost ?? 0,
    dropped: video.framesDropped ?? 0
  };
  if (!before || counters.at <= before.at) return { counters, sample: null };
  const seconds = (counters.at - before.at) / 1000;
  const transport = all.find(s => s.type === 'transport');
  const pair = (transport?.selectedCandidatePairId && report.get(transport.selectedCandidatePairId)) ||
    all.find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
  const back = own ? all.find(s => s.type === 'remote-inbound-rtp' && s.kind === 'video') : null;
  const round = (n: number | undefined, factor: number) => n == null ? null : Math.round(n * factor);
  return {
    counters,
    sample: {
      at: Math.round(counters.at),
      fps: Math.max(0, Math.round((counters.frames - before.frames) / seconds)),
      kbit: Math.max(0, Math.round((counters.bytes - before.bytes) * 8 / 1000 / seconds)),
      size: video.frameWidth ? `${video.frameWidth}x${video.frameHeight}` : '-',
      rtt: round(pair?.currentRoundTripTime, 1000),
      jitter: own ? null : round(video.jitter, 1000),
      lost: own ? 0 : Math.max(0, counters.lost - before.lost),
      dropped: own ? 0 : Math.max(0, counters.dropped - before.dropped),
      lostShare: round(back?.fractionLost, 100),
      limit: own && video.qualityLimitationReason !== 'none' ? video.qualityLimitationReason ?? '' : '',
      // Only the sending side's estimate says anything about the stream
      capacity: own ? round(pair?.availableOutgoingBitrate, 1 / 1000) : null
    }
  };
}

const clock = (at: number) => new Date(at).toTimeString().slice(0, 8);
const or = (n: number | null) => n == null ? '-' : String(n);

// The column names, then one row per sample, oldest first
export function historyTable(samples: Sample[], own: boolean): string[][] {
  const head = ['Time', 'fps', 'kbit/s', 'Picture', 'RTT ms',
    ...(own ? ['Lost %', 'Held back by', 'Capacity'] : ['Jitter ms', 'Lost', 'Dropped'])];
  return [head, ...samples.map(s => [clock(s.at), String(s.fps), String(s.kbit), s.size, or(s.rtt),
    ...(own ? [or(s.lostShare), s.limit || '-', or(s.capacity)] : [or(s.jitter), String(s.lost), String(s.dropped)])])];
}

export const historyText = (samples: Sample[], own: boolean): string =>
  [own ? 'Sent stream' : 'Received stream', ...historyTable(samples, own).map(row => row.join('\t'))].join('\n');

// A share connection as this needs it: a browser one or the desktop app's native one (share-peer.ts)
export interface StatsSource {
  stats(): Promise<RTCStatsReport>;
  readonly closed: boolean;
}

const histories = new WeakMap<StatsSource, Sample[]>();
export const historyOf = (pc: StatsSource): Sample[] => [...(histories.get(pc) ?? [])];

// Reads the connection once a second until it is closed
export function recordHistory(pc: StatsSource, own: boolean): void {
  const samples: Sample[] = [];
  histories.set(pc, samples);
  let counters: Counters | null = null;
  let reading = false;
  const timer = setInterval(async () => {
    if (pc.closed) return clearInterval(timer);
    if (reading) return;
    reading = true;
    try {
      const read = readSample(await pc.stats(), own, counters);
      if (!read) return;
      counters = read.counters;
      if (read.sample) samples.push(read.sample);
      if (samples.length > HISTORY_LENGTH) samples.shift();
    } catch {
      // closed while reading
    } finally {
      reading = false;
    }
  }, 1000);
}
