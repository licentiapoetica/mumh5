<script lang="ts">
  import Modal from './Modal.svelte';
  import BanForm from './BanForm.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { dateLocale, t } from '../lib/i18n.svelte.ts';
  import { banEnd, banStart, changeBans, formatAddress, readBans, splitDuration, type Ban, type BanChange } from '../core/bans.ts';

  // The bans of the server it was opened on. Every change is applied to a list read right before it
  let { onclose }: { onclose: () => void } = $props();

  const client = session.client;
  let bans = $state.raw<Ban[] | null>(null);
  let busy = $state(false);
  let error = $state('');
  // The ban being edited, or a new one
  let form = $state.raw<{ ban: Ban | null } | null>(null);
  let formError = $state('');

  async function load() {
    if (!client || busy) return;
    busy = true;
    error = '';
    bans = await readBans(client);
    busy = false;
    if (!bans) error = t('bans.unread');
  }
  void load();

  function open(ban: Ban | null) {
    form = { ban };
    formError = '';
    error = '';
  }

  async function change(what: BanChange) {
    if (!client || busy) return;
    busy = true;
    error = formError = '';
    const { result, bans: now } = await changeBans(client, what);
    busy = false;
    // A failed read before the change says nothing new about the list
    if (now || result !== 'unread') bans = now;
    if (result === 'done') { form = null; return; }
    const text = result === 'unread' ? t('bans.notWritten') : result === 'gone' ? t('bans.gone')
      : result === 'refused' ? t('bans.refused') : t('bans.unconfirmed');
    // What was typed stays only where trying again makes sense
    if (form && (result === 'unread' || result === 'refused')) formError = text;
    else { form = null; error = text; }
  }

  const where = (b: Ban) => { const a = formatAddress(b.address, b.mask); return a ? `${a.address}/${a.prefix}` : ''; };
  const nameOf = (b: Ban) => b.name || where(b) || b.hash;

  function askRemove(ban: Ban) {
    ui.prompt = {
      title: t('bans.removeTitle', { name: nameOf(ban) }), label: '', confirm: t('common.remove'), danger: true, input: 'none',
      text: t('bans.removeText'), onsubmit: () => void change({ remove: ban })
    };
  }

  const when = (at: number) => new Date(at).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  function lasts(b: Ban): string {
    if (!b.duration) return t('bans.permanent');
    const { amount, unit } = splitDuration(b.duration);
    const length = new Intl.NumberFormat(dateLocale(), { style: 'unit', unit, unitDisplay: 'long' }).format(amount);
    const end = banEnd(b);
    if (end == null) return length;
    return end <= Date.now() ? t('bans.ended', { length, time: when(end) }) : t('bans.until', { length, time: when(end) });
  }
</script>

<Modal title={t('bans.title')} {onclose} width={720} height={640}>
  <div class="top">
    <p>{t('bans.help')}</p>
    <!-- Not before the list could be read: a change would fail too -->
    <button class="btn" disabled={busy || !bans} onclick={() => open(null)}>{t('bans.add')}</button>
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if bans?.length}
    <ul aria-label={t('bans.list')}>
      {#each bans as b, i (i)}
        {@const start = banStart(b)}
        <li>
          <div class="info">
            <strong>{nameOf(b)}</strong>
            <dl>
              <dt>{t('common.address')}</dt><dd class="mono">{where(b) || t('bans.anyAddress')}</dd>
              {#if b.hash}<dt>{t('bans.hash')}</dt><dd class="mono">{b.hash}</dd>{/if}
              {#if b.reason}<dt>{t('bans.reason')}</dt><dd>{b.reason}</dd>{/if}
              <dt>{t('bans.start')}</dt><dd>{start == null ? t('common.unknown') : when(start)}</dd>
              <dt>{t('bans.duration')}</dt><dd>{lasts(b)}</dd>
            </dl>
          </div>
          <span class="acts">
            <button class="btn small" disabled={busy} aria-label={t('common.editNamed', { name: nameOf(b) })} onclick={() => open(b)}>{t('common.edit')}</button>
            <button class="btn small danger" disabled={busy} aria-label={t('common.removeNamed', { name: nameOf(b) })} onclick={() => askRemove(b)}>{t('common.remove')}</button>
          </span>
        </li>
      {/each}
    </ul>
  {:else if bans}
    <p class="dim">{t('bans.none')}</p>
  {:else if busy}
    <p class="dim">{t('common.loading')}</p>
  {/if}
  {#snippet footer()}
    <button class="btn" disabled={busy} onclick={load}>{t('common.refresh')}</button>
    <button class="btn primary" onclick={onclose}>{t('common.done')}</button>
  {/snippet}
</Modal>

{#if form}
  {#key form}
    <BanForm ban={form.ban} {busy} error={formError} onclose={() => (form = null)}
      onsubmit={add => change({ add, remove: form?.ban ?? undefined })} />
  {/key}
{/if}

<style>
  .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
  .top p { margin: 0; color: var(--text-dim); }
  .top .btn { flex: none; }
  .dim { color: var(--text-dim); }
  .error { margin: 0 0 14px; color: var(--danger); }
  ul { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); }
  li { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 12px; }
  li + li { border-top: 1px solid var(--line); }
  .info { min-width: 0; }
  strong { overflow-wrap: anywhere; }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 12px; margin: 6px 0 0; font-size: 13px; }
  dt { color: var(--text-dim); }
  dd { margin: 0; overflow-wrap: anywhere; user-select: text; }
  .mono { font-family: var(--mono); }
  .acts { flex: none; display: inline-flex; gap: 6px; }
  @media (max-width: 480px) {
    .top, li { flex-direction: column; }
  }
</style>
