<script lang="ts">
  import Modal from './Modal.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import { banFromDraft, draftOf, parseAddress, type Ban } from '../core/bans.ts';

  // ban: the one being edited, null for a new one
  let { ban, busy, error, onsubmit, onclose }:
    { ban: Ban | null; busy: boolean; error: string; onsubmit: (ban: Ban) => void; onclose: () => void } = $props();

  // svelte-ignore state_referenced_locally
  const draft = $state(draftOf(ban));
  const made = $derived(banFromDraft(draft, ban));
  const wrong = $derived('problems' in made ? made.problems : {});
  const whole = $derived(parseAddress(draft.address.trim())?.v4 === false ? '128' : '32');

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!busy && 'ban' in made) onsubmit(made.ban);
  }
</script>

<Modal title={ban ? t('bans.editTitle') : t('bans.add')} {onclose} width={520}>
  <form id="ban-form" onsubmit={submit}>
    <div class="pair">
      <div class="wide">
        <label for="ban-address">{t('common.address')}</label>
        <!-- svelte-ignore a11y_autofocus -->
        <input id="ban-address" bind:value={draft.address} autofocus autocomplete="off" spellcheck="false" aria-invalid={!!wrong.address} />
      </div>
      <div>
        <label for="ban-mask">{t('bans.mask')}</label>
        <input id="ban-mask" bind:value={draft.mask} inputmode="numeric" autocomplete="off" placeholder={whole} disabled={!draft.address.trim()}
          title={t('bans.maskHelp')} aria-invalid={!!wrong.mask} />
      </div>
    </div>
    {#if wrong.address}<p class="error">{t('bans.badAddress')}</p>
    {:else if wrong.mask}<p class="error">{whole === '32' ? t('bans.badMask4') : t('bans.badMask6')}</p>{/if}

    <label for="ban-hash">{t('bans.hash')}</label>
    <input id="ban-hash" class="mono" bind:value={draft.hash} autocomplete="off" spellcheck="false" aria-invalid={!!wrong.hash} />
    {#if wrong.hash}<p class="error">{t('bans.badHash')}</p>
    {:else}<p class="help">{t('bans.either')}</p>{/if}

    <label for="ban-name">{t('common.name')}</label>
    <input id="ban-name" bind:value={draft.name} autocomplete="off" title={t('bans.nameHelp')} />

    <label for="ban-reason">{t('bans.reason')}</label>
    <input id="ban-reason" bind:value={draft.reason} autocomplete="off" />

    <label for="ban-unit">{t('bans.duration')}</label>
    <div class="pair">
      {#if draft.unit !== 'permanent'}
        <input bind:value={draft.amount} inputmode="numeric" autocomplete="off" aria-label={t('bans.amount')} aria-invalid={!!wrong.amount} />
      {/if}
      <select id="ban-unit" class="wide" bind:value={draft.unit}>
        <option value="permanent">{t('bans.permanent')}</option>
        <option value="second">{t('bans.seconds')}</option>
        <option value="minute">{t('bans.minutes')}</option>
        <option value="hour">{t('bans.hours')}</option>
        <option value="day">{t('bans.days')}</option>
      </select>
    </div>
    {#if wrong.amount}<p class="error">{t('bans.badAmount')}</p>
    {:else if ban && draft.unit !== 'permanent'}<p class="help">{t('bans.fromStart')}</p>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  </form>
  {#snippet footer()}
    <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
    <button class="btn primary" type="submit" form="ban-form" disabled={busy || !('ban' in made)}>{ban ? t('common.save') : t('perm.ban')}</button>
  {/snippet}
</Modal>

<style>
  .pair { display: flex; gap: 10px; }
  .pair > * { flex: 1; min-width: 0; }
  .pair > .wide { flex: 3; }
  .mono { font-family: var(--mono); }
  .help, .error { margin: 6px 0 0; font-size: 13px; }
  .help { color: var(--text-dim); }
  .error { color: var(--danger); }
</style>
