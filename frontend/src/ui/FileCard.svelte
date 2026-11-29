<script lang="ts">
  import { statusText } from '../lib/status-text.ts';
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import MediaCard from './MediaCard.svelte';
  import MediaPlayer from './MediaPlayer.svelte';
  import PdfPreview from './PdfPreview.svelte';
  import FileDetails from './FileDetails.svelte';
  import { files, fileKind, type Transfer } from '../lib/files.svelte.ts';
  import { session, sessions } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { formatBytes } from '../lib/html.ts';
  import type { FileMeta } from '../core/file-transfer.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // A file sent through the Mumble server: the preview picture until it is here, then the file itself
  let { meta, poster, author }: { meta: FileMeta; poster: string; author: number | null } = $props();

  const transfer = $derived<Transfer | undefined>(files.transfers[meta.i]);
  const kind = $derived(fileKind(meta));
  const ready = $derived(transfer?.state === 'ready');
  const busy = $derived(transfer?.state === 'finding' || transfer?.state === 'loading');
  let showDetails = $state(false);
  // People getting it from us right now, and how far each got with our part
  const receiving = $derived((transfer?.peers ?? []).filter(p => p.dir === 'to' && (p.state === 'active' || p.state === 'connecting' || p.state === 'waiting') && p.bytes > 0));
  const sendRate = $derived(receiving.reduce((n, p) => n + p.rate, 0));
  const sendProgress = $derived(receiving.length ? receiving.reduce((n, p) => n + Math.min(1, p.bytes / meta.s), 0) / receiving.length * 100 : undefined);

  $effect(() => { const m = meta; untrack(() => files.check(m)); });

  // A server with default limits carries about 200 KB a second from each person sending
  function eta(bytes: number): string {
    const s = bytes / 200_000;
    return s < 60 ? t('file.lessMinute') : s < 5400 ? t('file.aboutMin', { n: Math.round(s / 60) }) : t('file.aboutHours', { n: Math.round(s / 3600) });
  }

  const status = $derived.by(() => {
    if (!transfer || transfer.state === 'idle') return formatBytes(meta.s);
    if (transfer.state === 'finding') return transfer.directAsk != null ? t('file.choose') : t('file.looking');
    if (transfer.state === 'loading') {
      const route = transfer.link === 'direct' ? `, ${t('stats.direct')}` : transfer.link === 'relay' ? `, ${t('file.throughRelay')}` : transfer.link === 'mumpeer' ? `, ${t('file.throughMumpeer')}` : '';
      return `${t('stats.of', { n: formatBytes(transfer.got), total: formatBytes(meta.s) })}${transfer.rate ? `, ${formatBytes(Math.round(transfer.rate))}/s` : ''}${route}`;
    }
    if (transfer.state === 'failed') return statusText(transfer.error);
    return formatBytes(meta.s) + (transfer.sending ? `, ${t('file.sendingTo', { n: transfer.sending })}${sendRate > 0 ? `, ${formatBytes(Math.round(sendRate))}/s` : ''}` : '');
  });

  const get = () => files.download(sessions.active, meta, author);
</script>

<MediaCard file fit={kind === 'image'} name={meta.n} detail={status} icon={kind === 'image' ? 'image' : kind === 'video' ? 'screen' : kind === 'audio' ? 'headphones' : 'file'}
  href={ready ? transfer!.url : undefined} failed={transfer?.state === 'failed'} progress={busy ? (transfer!.got / Math.max(1, meta.s)) * 100 : sendProgress}
  progressLabel={busy ? undefined : t('file.sendingName', { name: meta.n })}>
  {#snippet actions()}
    {#if transfer && transfer.state !== 'idle' || transfer?.peers.length}
      <button class="icon-btn" class:on={showDetails} title={t('file.details')} aria-label={t('file.detailsOf', { name: meta.n })} aria-pressed={showDetails}
        onclick={() => (showDetails = !showDetails)}><Icon name="info" size={18} /></button>
    {/if}
    {#if busy}
      <button class="icon-btn" title={t('file.stop')} aria-label={t('file.stopNamed', { name: meta.n })} onclick={() => files.cancel(meta.i)}><Icon name="x" size={18} /></button>
    {:else if !ready}
      <button class="btn" title={t('file.viaServer', { time: eta(meta.s) })} onclick={get}>{transfer?.state === 'failed' ? t('common.tryAgain') : t('common.download')}</button>
    {/if}
  {/snippet}
  {#snippet extra()}
    {#if busy && transfer?.directAsk != null}
      {@const who = session.user(transfer.directAsk)}
      <div class="ask" role="group" aria-label={t('file.direct')}>
        <span>{t('file.directOffer', { name: who ? store.displayName(who) : t('file.someone') })}</span>
        <button class="btn" title={t('file.declineHint')} onclick={() => files.declineDirect(meta.i)}>{t('file.decline')}</button>
        <button class="btn primary" onclick={() => files.allowDirect(meta.i)}>{t('file.allow')}</button>
      </div>
    {/if}
    {#if showDetails}<FileDetails {meta} {transfer} />{/if}
  {/snippet}
  {#if ready && kind === 'image'}
    <img src={transfer!.url} alt={meta.n} />
  {:else if ready && (kind === 'video' || kind === 'audio')}
    <MediaPlayer {kind} url={transfer!.url} name={meta.n} />
  {:else if ready && kind === 'pdf'}
    <PdfPreview url={transfer!.url} name={meta.n} />
  {:else if !ready && poster}
    <button class="poster" title={busy ? meta.n : t('file.downloadTime', { time: eta(meta.s - (transfer?.got ?? 0)) })} disabled={busy} onclick={get}>
      <img src={poster} alt="" />
      {#if kind === 'video' && !busy}<span class="play"><Icon name="download" size={28} /></span>{/if}
    </button>
  {/if}
</MediaCard>

<style>
  .icon-btn.on { color: var(--text); background: var(--bg-active); }
  .ask { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-top: 1px solid var(--line); background: var(--bg-0); font-size: 12px; color: var(--text-dim); }
  .ask span { flex: 1; min-width: 0; }
  .ask .btn { flex: none; }
  @media (max-width: 480px) { .ask { flex-wrap: wrap; } .ask span { flex-basis: 100%; } }
  .poster { position: relative; display: block; padding: 0; max-width: 100%; }
  .poster:disabled { cursor: default; }
  .play { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #fff; background: rgb(0 0 0 / 0.25); }
</style>
