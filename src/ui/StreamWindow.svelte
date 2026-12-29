<script lang="ts">
  import type { Snippet } from 'svelte';
  import ContextMenu from './ContextMenu.svelte';

  // A stream in a window of its own (stream-window.svelte.ts). The view belongs to the stage in the
  // main window; the menu has to be here, since the app's one shows only over the app.
  let { win, view }: { win: Window; view: Snippet } = $props();
</script>

{@render view()}
<ContextMenu {win} />
