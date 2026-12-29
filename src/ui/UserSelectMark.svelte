<script lang="ts">
  import { session } from '../lib/session.svelte.ts';
  // left: its place in the row's indent
  let { id, left }: { id: number; left: number } = $props();
</script>

{#if session.selectingUsers}
  <span class="user-check" class:checked={session.selectedUsers.includes(id)} style:left="{left}px" aria-hidden="true"></span>
{/if}

<style>
  /* Out of the row's flow, so starting a selection moves nothing */
  .user-check { position: absolute; top: calc(50% - 7px); width: 14px; height: 14px; border: 1px solid var(--line-strong); background: var(--bg-1); pointer-events: none; }
  .user-check.checked { background: var(--accent); border-color: var(--accent); }
  .user-check.checked::after { content: ''; position: absolute; left: 4px; top: 1px; width: 4px; height: 7px; border: solid var(--bg-1); border-width: 0 2px 2px 0; transform: rotate(45deg); }
</style>
