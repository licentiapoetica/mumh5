<script lang="ts">
  import { ui } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // what: the name in the button and the question; small: a link beside a heading
  // note: what else happens, said before confirming
  let { what, changed, onreset, note = '', small = false }:
    { what: string; changed: boolean; onreset: () => void; note?: string; small?: boolean } = $props();

  function ask() {
    ui.prompt = {
      title: t('reset.question', { what }), label: '', confirm: t('common.reset'), input: 'none',
      text: note || t('reset.defaultNote'),
      onsubmit: () => onreset()
    };
  }
</script>

<button class={small ? 'link' : 'btn'} disabled={!changed} aria-label={small ? t('reset.button', { what }) : undefined}
  title={changed ? '' : t('reset.atDefaults')} onclick={ask}>{small ? t('common.reset') : t('reset.button', { what })}</button>

<style>
  .link { flex: none; color: var(--link); font-size: 13px; }
  .link:disabled { color: var(--text-faint); }
</style>
