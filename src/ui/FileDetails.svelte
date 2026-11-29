<script lang="ts">
  import { statusText } from '../lib/status-text.ts';
  import { currentLanguage, t, tn } from '../lib/i18n.svelte.ts';
  import { onDestroy, onMount } from 'svelte';
  import { files, type Transfer } from '../lib/files.svelte.ts';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { formatBytes } from '../lib/html.ts';
  import { pieceCount, type FileMeta } from '../core/file-transfer.ts';
  import type { PeerStat } from '../lib/file-meters.ts';

  // The details of a file transfer: pieces, speed and time, and everyone it comes from or goes to,
  // with the route and, for a WebRTC link, its path. Read from files.svelte.ts once a second.
  let { meta, transfer }: { meta: FileMeta; transfer: Transfer | undefined } = $props();

  let now = $state(Date.now());
  let serverRtt = $state<number | null>(null);
  function read() {
    now = Date.now();
    const r = session.client?.link.read(now);
    serverRtt = r?.answers ? Math.round(r.rtt) : null;
  }
  read();
  const clock = setInterval(read, 1000);
  onMount(() => files.details(meta.i, true));
  onDestroy(() => { clearInterval(clock); files.details(meta.i, false); });

  const secs = (ms: number) => ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
  const rate = (r: number) => `${formatBytes(Math.round(r))}/s`;
  const ROUTE: Record<PeerStat['route'], string> = $derived({ server: t('transfer.route.server'), direct: t('stats.direct'), relay: t('transfer.route.relay'), mumpeer: 'mumpeer' });
  const stateOf = (p: PeerStat) => ({
    waiting: t('transfer.waiting'), connecting: t('transfer.connecting'), active: p.dir === 'from' ? t('transfer.sendingYou') : t('transfer.receiving'),
    done: p.dir === 'from' ? t('transfer.done') : t('transfer.hasIt'), gone: p.dir === 'from' ? t('transfer.stopped') : t('transfer.left')
  })[p.state];
  // "35 direct, 1 Mumble server" when more than one route carried pieces
  const mix = (p: PeerStat) => {
    const parts = (Object.entries(p.via) as [PeerStat['route'], number][]).filter(([, n]) => n > 0);
    return parts.length > 1 ? ` (${parts.map(([r, n]) => `${n} ${ROUTE[r]}`).join(', ')})` : '';
  };
  const LINK: Record<PeerStat['route'], string> = $derived({ server: t('access.group.server'), direct: t('transfer.linkDirect'), relay: t('transfer.linkRelayed'), mumpeer: 'Mumpeer' });
  const linkLine = (p: PeerStat) => {
    const l = p.link;
    if (!l) return '';
    const r = { route: LINK[l.route] };
    const why = l.reason ? `: ${statusText(l.reason)}` : '';
    if (l.state === 'ask') return t('transfer.link.ask', r);
    if (l.state === 'connecting') return t('transfer.link.connecting', r);
    if (l.state === 'open') return p.state === 'done' ? t('transfer.link.used', r) : t('transfer.link.up', r);
    if (l.state === 'closed') return t('transfer.link.closed', r) + why;
    if (l.state === 'failed') return t('transfer.link.failed', r) + why;
    if (l.state === 'declined') return t('transfer.link.declined', r) + why;
    return t('transfer.link.none', { route: currentLanguage() === 'en' ? r.route.toLowerCase() : r.route }) + why;
  };
  const SETTING = $derived({ off: t('transfer.setting.off'), relay: t('transfer.setting.relay'), direct: t('transfer.setting.direct') });
  const nameOf = (id: number) => { const u = session.user(id); return u ? store.displayName(u) : `#${id}`; };

  const downloading = $derived(!!transfer?.started);
  const count = $derived(transfer?.count || pieceCount(meta));
  const elapsed = $derived(transfer?.started ? (transfer.ended || now) - transfer.started : 0);
  const from = $derived((transfer?.peers ?? []).filter(p => p.dir === 'from'));
  const to = $derived((transfer?.peers ?? []).filter(p => p.dir === 'to'));
</script>

<div class="details" role="region" aria-label={t('file.details')}>
  <dl>
    {#if downloading}
      <dt>{t('transfer.pieces')}</dt><dd>{t('transfer.piecesOf', { n: transfer!.state === 'ready' ? count : transfer!.pieces, total: count, size: formatBytes(meta.c) })}</dd>
      <dt>{t('transfer.speed')}</dt><dd>{transfer!.state === 'loading' ? `${t('transfer.now', { rate: rate(transfer!.rate) })}, ` : ''}{elapsed > 0 ? t('transfer.average', { rate: rate((transfer!.state === 'ready' ? meta.s : transfer!.got) / (elapsed / 1000)) }) : '...'}</dd>
      <dt>{t('stats.time')}</dt><dd>{secs(elapsed)}{transfer!.state === 'loading' && transfer!.rate > 0 ? `, ${t('transfer.remaining', { time: secs(((meta.s - transfer!.got) / transfer!.rate) * 1000) })}` : ''}</dd>
    {:else}
      <dt>{t('transfer.pieces')}</dt><dd>{t('transfer.piecesEach', { n: count, size: formatBytes(meta.c) })}</dd>
    {/if}
    <dt>{t('transfer.check')}</dt><dd title={t('transfer.hashHint')}>{meta.h.slice(0, 16)}...{transfer?.state === 'ready' && downloading ? `, ${t('transfer.matched')}` : downloading ? `, ${t('transfer.checkedLater')}` : ''}</dd>
    {#if serverRtt != null}<dt>{t('transfer.rtt')}</dt><dd>{serverRtt} ms</dd>{/if}
    <dt>{t('transfer.linksHere')}</dt><dd>{SETTING[store.settings.fileLink] ?? SETTING.off}</dd>
    {#if store.settings.fileLink !== 'off'}<dt>{t('transfer.mumpeer')}</dt><dd>{statusText(session.mumpeer.fileStatus)}</dd>{/if}
  </dl>

  {#snippet people(title: string, list: PeerStat[])}
    <h4>{title}</h4>
    <ul>
      {#each list as p (p.session)}
        <li>
          <span class="who">{nameOf(p.session)}</span>
          <span class="what">{ROUTE[p.route]}, {stateOf(p)}</span>
          <!-- What we got from someone counts each piece once; what we sent can include pieces sent again -->
          <span class="num">{p.dir === 'from' ? `${formatBytes(p.bytes)} (${Math.min(100, Math.round((p.bytes / meta.s) * 100))}%)` : t('transfer.sent', { size: formatBytes(p.bytes) })}, {tn('transfer.pieceCount', p.pieces)}{mix(p)}{p.rate > 0 ? `, ${rate(p.rate)}` : ''}</span>
          {#if p.link}<span class="link" class:bad={p.link.state === 'failed' || p.link.state === 'declined' || p.link.state === 'none'}>{linkLine(p)}</span>{/if}
          {#if p.path}<span class="path">{p.path}</span>{/if}
        </li>
      {/each}
    </ul>
  {/snippet}
  {#if from.length}{@render people(t('transfer.from'), from)}{/if}
  {#if to.length}{@render people(t('transfer.to'), to)}{/if}
  {#if !from.length && !to.length}<p>{t('transfer.nobody')}</p>{/if}
</div>

<style>
  .details { padding: 8px 10px 10px; border-top: 1px solid var(--line); background: var(--bg-0); font-size: 12px; color: var(--text-dim); user-select: text; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 12px; margin: 0; }
  dt { white-space: nowrap; }
  dd { margin: 0; color: var(--text); font-family: var(--mono); font-size: 11px; overflow-wrap: anywhere; align-self: center; }
  h4 { margin: 10px 0 4px; font-size: 11px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; color: var(--text-faint); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: grid; grid-template-columns: minmax(0, auto) minmax(0, 1fr); gap: 0 10px; padding: 4px 0; }
  li + li { border-top: 1px solid var(--line); }
  .who { color: var(--text); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .what { text-align: right; }
  .num, .path { grid-column: 1 / -1; font-family: var(--mono); font-size: 11px; color: var(--text); overflow-wrap: anywhere; }
  .path { color: var(--text-dim); }
  .link { grid-column: 1 / -1; font-size: 11px; color: var(--text); overflow-wrap: anywhere; }
  .link.bad { color: var(--warn); }
  p { margin: 8px 0 0; }
</style>
