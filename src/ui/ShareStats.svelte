<script lang="ts">
  import { onDestroy } from 'svelte';
  import { share } from '../lib/share.svelte.ts';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { historyTable, historyText, type Sample } from '../lib/share-history.ts';

  // "Stats for nerds" over the stream: codecs, picture, bitrate and the network path, read
  // from the WebRTC connection once a second. own: our stream (one block per viewer).
  // session: whose stream, when it is one we watch
  let { own, session: watched = null, onclose }: { own: boolean; session?: number | null; onclose: () => void } = $props();

  type Row = [string, string];
  let blocks = $state.raw<{ title: string; rows: Row[]; history: Sample[] }[]>([]);
  let showHistory = $state(false);
  // Which block was copied last, and whether that worked
  let copied = $state<{ title: string; text: string } | null>(null);

  async function copy(event: MouseEvent, title: string, history: Sample[]) {
    // The clipboard of the window the button is in, which may be the stream's own
    const clipboard = (event.currentTarget as HTMLElement).ownerDocument.defaultView!.navigator.clipboard;
    const text = [title, historyText(history, own)].filter(Boolean).join('\n');
    copied = { title, text: await clipboard.writeText(text).then(() => 'Copied', () => 'Could not copy') };
  }
  // Byte counters from the previous reading, for the bitrate
  const last = new Map<string, { bytes: number; at: number }>();

  const kbit = (key: string, bytes: number | undefined, at: number): string => {
    if (bytes == null) return 'n/a';
    const prev = last.get(key);
    last.set(key, { bytes, at });
    if (!prev || at <= prev.at) return '...';
    return `${Math.round(((bytes - prev.bytes) * 8) / (at - prev.at))} kbit/s`;
  };
  const ms = (seconds: number | undefined) => seconds == null ? 'n/a' : `${Math.round(seconds * 1000)} ms`;
  const codecName = (report: RTCStatsReport, id?: string): string => {
    const c = id ? report.get(id) : null;
    if (!c) return 'n/a';
    const profile = /profile-level-id=([0-9a-f]+)/i.exec(c.sdpFmtpLine ?? '')?.[1];
    const stereo = /stereo=1/.test(c.sdpFmtpLine ?? '') ? ', stereo' : '';
    return `${String(c.mimeType).split('/')[1]}${profile ? ` (${profile})` : ''}${c.clockRate && c.mimeType.startsWith('audio') ? `, ${c.clockRate / 1000} kHz${stereo}` : ''}`;
  };
  const KIND: Record<string, string> = { host: 'direct', srflx: 'direct, through a router (STUN)', prflx: 'direct, through a router', relay: 'relayed (TURN)' };

  function describe(report: RTCStatsReport, key: string): Row[] {
    const all = [...report.values()];
    const rows: Row[] = [];
    const rtp = (type: string, kind: string) => all.find(s => s.type === type && s.kind === kind);
    const video = rtp(own ? 'outbound-rtp' : 'inbound-rtp', 'video');
    const audio = rtp(own ? 'outbound-rtp' : 'inbound-rtp', 'audio');
    if (video) {
      rows.push(['Video codec', codecName(report, video.codecId)]);
      if (video.frameWidth) rows.push(['Picture', `${video.frameWidth}x${video.frameHeight}${video.framesPerSecond != null ? `, ${Math.round(video.framesPerSecond)} fps` : ''}`]);
      rows.push(['Video bitrate', kbit(`${key}v`, own ? video.bytesSent : video.bytesReceived, video.timestamp)]);
      if (own) {
        if (video.encoderImplementation) rows.push(['Encoder', video.encoderImplementation]);
        if (video.qualityLimitationReason && video.qualityLimitationReason !== 'none') rows.push(['Held back by', video.qualityLimitationReason]);
      } else {
        if (video.decoderImplementation) rows.push(['Decoder', video.decoderImplementation]);
        rows.push(['Frames dropped', `${video.framesDropped ?? 0} of ${video.framesReceived ?? 0}`]);
        rows.push(['Video packets lost', `${video.packetsLost ?? 0} of ${(video.packetsReceived ?? 0) + (video.packetsLost ?? 0)}`]);
        rows.push(['Video jitter', ms(video.jitter)]);
      }
    }
    // A screen share without sound still has a place for it, with nothing sent
    if (audio && (own ? audio.bytesSent : audio.bytesReceived)) {
      rows.push(['Audio codec', codecName(report, audio.codecId)]);
      rows.push(['Audio bitrate', kbit(`${key}a`, own ? audio.bytesSent : audio.bytesReceived, audio.timestamp)]);
      if (!own) rows.push(['Audio packets lost', String(audio.packetsLost ?? 0)]);
    } else rows.push(['Audio', 'none']);
    if (own) {
      // What the viewer reports back about our packets
      const back = all.find(s => s.type === 'remote-inbound-rtp' && s.kind === 'video');
      if (back) rows.push(['Lost on the way', `${Math.round((back.fractionLost ?? 0) * 100)}%`]);
    }
    const transport = all.find(s => s.type === 'transport');
    const pair = (transport?.selectedCandidatePairId && report.get(transport.selectedCandidatePairId)) || all.find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    if (pair) {
      const local = report.get(pair.localCandidateId), remote = report.get(pair.remoteCandidateId);
      // What this side had to offer. A route discovered during the checks (prflx) is still a
      // relayed one when relays were all we had.
      const mine = all.filter(s => s.type === 'local-candidate' && s.candidateType !== 'prflx');
      const relays = mine.filter(s => s.candidateType === 'relay');
      const relayed = local?.candidateType === 'relay' || (local?.candidateType === 'prflx' && relays.length > 0 && relays.length === mine.length);
      const relayVia = (local?.relayProtocol ?? relays[0]?.relayProtocol) as string | undefined;
      // A relayed route is UDP beyond the relay; what matters is how we reach the relay
      rows.push(['Connection', relayed ? `${KIND.relay}${relayVia ? `, reached over ${relayVia.toUpperCase()}` : ''}`
        : `${KIND[local?.candidateType] ?? local?.candidateType ?? 'n/a'}, ${String(local?.protocol ?? '').toUpperCase()}`]);
      const count = (type: string) => mine.filter(s => s.candidateType === type).length;
      rows.push(['Routes offered', `${count('host')} direct, ${count('srflx')} through STUN, ${relays.length} relayed`]);
      if (remote?.candidateType) rows.push(['Other side', KIND[remote.candidateType] ?? remote.candidateType]);
      rows.push(['Round trip', ms(pair.currentRoundTripTime)]);
      if (pair.availableOutgoingBitrate) rows.push(['Estimated capacity', `${Math.round(pair.availableOutgoingBitrate / 1000)} kbit/s`]);
    } else rows.push(['Connection', 'not established']);
    return rows;
  }

  async function read() {
    const reports = await share.reports(own, watched ?? undefined);
    blocks = reports.map(r => {
      const user = r.viewer != null ? session.user(r.viewer) : undefined;
      const title = r.viewer == null ? '' : `To ${user ? store.displayName(user) : `#${r.viewer}`}`;
      return { title, rows: describe(r.report, String(r.viewer)), history: r.history };
    });
  }
  read();
  const timer = setInterval(read, 1000);
  onDestroy(() => clearInterval(timer));
</script>

<div class="nerd" role="status" aria-label="Stream statistics">
  <button class="close" onclick={onclose} aria-label="Close statistics">x</button>
  {#each blocks as b (b.title)}
    {#if b.title}<strong>{b.title}</strong>{/if}
    <dl>{#each b.rows as [k, v] (k)}<dt>{k}</dt><dd>{v}</dd>{/each}</dl>
    <div class="actions">
      <button onclick={() => showHistory = !showHistory} aria-expanded={showHistory}>{showHistory ? 'Hide history' : 'Show history'}</button>
      <button onclick={e => copy(e, b.title, b.history)} disabled={!b.history.length}
        title="Up to the last 10 minutes of this connection, one line a second">Copy history</button>
      {#if copied && copied.title === b.title}<span>{copied.text}</span>{/if}
    </div>
    {#if showHistory}
      {@const table = historyTable(b.history, own)}
      <div class="history">
        <table aria-label="Statistics history">
          <thead><tr>{#each table[0] as h (h)}<th>{h}</th>{/each}</tr></thead>
          <!-- Newest first, so the latest is in view without scrolling -->
          <tbody>{#each table.slice(1).reverse() as line, i (table.length - i)}<tr>{#each line as cell, c (c)}<td>{cell}</td>{/each}</tr>{/each}</tbody>
        </table>
      </div>
    {/if}
  {:else}
    <p>{own ? 'Nobody is watching yet.' : 'Not connected.'}</p>
  {/each}
</div>

<style>
  .nerd { position: absolute; top: 8px; left: 8px; z-index: 2; max-width: calc(100% - 16px); max-height: calc(100% - 16px); overflow: auto; padding: 8px 28px 8px 10px;
    background: rgb(0 0 0 / 0.78); color: #e8e8e8; font: 11px/1.5 var(--mono); user-select: text; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 0 12px; margin: 0; }
  dt { color: #9aa; white-space: nowrap; }
  dd { margin: 0; overflow-wrap: anywhere; }
  strong { display: block; margin: 6px 0 2px; color: #fff; }
  strong:first-of-type { margin-top: 0; }
  p { margin: 0; }
  .actions { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
  .actions button { padding: 1px 6px; border: 1px solid #667; color: #ccc; font: inherit; }
  .actions button:hover:enabled { color: #fff; }
  .actions button:disabled { opacity: 0.5; }
  .history { max-height: 220px; overflow: auto; margin-top: 4px; }
  table { border-collapse: collapse; white-space: nowrap; }
  th, td { padding: 0 8px 0 0; text-align: right; }
  th { position: sticky; top: 0; background: #000; color: #9aa; font-weight: 400; }
  .close { position: absolute; top: 2px; right: 4px; padding: 2px 6px; color: #ccc; font: inherit; }
  .close:hover { color: #fff; }
</style>
