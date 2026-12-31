<script lang="ts">
  import Prompt from './Prompt.svelte';
  import SettingsDialog from './SettingsDialog.svelte';
  import type { ui } from '../lib/ui.svelte.ts';

  type Tab = typeof ui.settingsTab;
  let { tab, jump, onclose }: { tab: Tab; jump: { tab: Tab } | null; onclose: () => void } = $props();
</script>

<SettingsDialog {tab} {jump} {onclose} windowed />
<!-- A question from Settings (a reset, an identity) belongs in this window -->
<Prompt place="settings" />
