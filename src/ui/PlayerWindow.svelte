<script lang="ts">
  import AddonPlayer from './AddonPlayer.svelte';
  import ChannelPlayer from './ChannelPlayer.svelte';
  import MediaDialog from './MediaDialog.svelte';
  import PromptDialog from './PromptDialog.svelte';
  import ToolbarEditor from './ToolbarEditor.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import { sessions, type Session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // The media player in a window of its own (player-window.svelte.ts), with its lists and their
  // questions. It follows you between the channels of its server.
  let { source, onclose, ontitle }: { source: Session; onclose: () => void; ontitle: (title: string) => void } = $props();

  const id = $derived(source.status === 'connected' ? source.self?.channelId : undefined);
  const player = $derived(id == null ? undefined : source.media.channels[id]);
  let lists = $state(false);
  let question = $state.raw<typeof ui.prompt>(null);

  $effect(() => () => { if (ui.toolbarEdit?.windowed) ui.toolbarEdit = null; });
  $effect(() => ontitle(player?.item?.title || t('cm.title')));
  // Nothing to show here any more, or the player was hidden in the app. After this update, since
  // closing unmounts this component
  $effect(() => { if (!player || store.settings.mediaPlayerHidden || !sessions.list.includes(source)) queueMicrotask(onclose); });
</script>

{#if id != null && player}
  {#key id}
    <ChannelPlayer {id} {source} windowed onlists={() => (lists = true)} />
    {#if lists}<MediaDialog {id} {source} ask={q => (question = q)} onclose={() => (lists = false)} />{/if}
  {/key}
{/if}
<AddonPlayer windowed />
{#if ui.toolbarEdit?.windowed}<ToolbarEditor />{/if}
{#if question}
  <PromptDialog {...question} onclose={() => { const q = question; question = null; q?.oncancel?.(); }} />
{/if}
