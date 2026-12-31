<script lang="ts">
  import PromptDialog from './PromptDialog.svelte';
  import { ui } from '../lib/ui.svelte.ts';
  import { promptPlace } from '../lib/prompt-place.svelte.ts';

  // The question in ui.prompt, if this window is the one to ask it; null is the main window
  let { place = null }: { place?: typeof promptPlace.current } = $props();
</script>

{#if ui.prompt && promptPlace.current === place}
  <PromptDialog {...ui.prompt} onclose={() => { const p = ui.prompt; ui.prompt = null; p?.oncancel?.(); }} />
{/if}
