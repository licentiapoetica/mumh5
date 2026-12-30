<script lang="ts">
  import Modal from './Modal.svelte';
  import { SHORTCUT_IDS, format } from '../core/shortcuts.ts';
  import { shortcutLabel, shortcutMap } from '../lib/shortcuts.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let { onclose }: { onclose: () => void } = $props();
  const map = $derived(shortcutMap());
</script>

<Modal title={t('shortcuts.title')} {onclose} width={420}>
  <div class="list">
    {#each SHORTCUT_IDS as id (id)}
      <div class="item"><span>{shortcutLabel(id)}</span>
        <kbd>{map[id] ? format(map[id]) : t('shortcuts.unbound')}</kbd></div>
    {/each}
    <div class="item"><span>{t('shortcuts.fullScreen')}</span><kbd>F</kbd></div>
  </div>
</Modal>

<style>
  .list { display: flex; flex-direction: column; gap: 8px; }
  .item { display: flex; justify-content: space-between; gap: 12px; align-items: center; }
  kbd { font: inherit; padding: 2px 8px; border: 1px solid var(--line-strong); background: var(--bg-2); text-align: right; }
</style>
