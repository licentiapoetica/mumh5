<script lang="ts">
  import Icon from './Icon.svelte';
  import { t } from '../lib/i18n.svelte.ts';

  let { size = 14 }: { size?: number } = $props();
</script>

<span class="admin-badge" role="img" aria-label={t('roles.serverAdmin')} title={t('roles.serverAdmin')}><Icon name="crown" {size} /></span>

<style>
  .admin-badge { flex: none; display: inline-flex; vertical-align: -2px; color: var(--warn); }
</style>
