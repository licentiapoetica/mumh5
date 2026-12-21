<script lang="ts">
  import { desktop, windowState, type WindowFrameState } from '../lib/native.ts';
  import WindowCaption from './WindowCaption.svelte';

  let { name, root, frame }: { name: string; root: HTMLElement; frame: HTMLElement } = $props();
  let state = $state<WindowFrameState>({ mode: 'system', maximized: false, fullscreen: false, snapped: false });

  $effect(() => desktop?.windowFrame.onPopupState(name, next => { state = next; }));
  $effect(() => {
    const custom = state.mode !== 'system';
    frame.classList.toggle('app-frame', custom);
    frame.dataset.windowFrame = state.mode;
    frame.dataset.windowState = windowState(state);
    if (custom) root.id = 'app';
    else root.removeAttribute('id');
  });
</script>

{#if state.mode !== 'system'}<WindowCaption maximized={state.maximized} popup={name} />{/if}
