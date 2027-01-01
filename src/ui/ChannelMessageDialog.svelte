<script lang="ts">
  import Modal from './Modal.svelte';
  import Composer from './Composer.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // A voice channel you are not in has no chat (Murmur delivers its messages to the people inside),
  // so this is the composer alone: pictures, files, formatting and code work as in a chat.
  // With its subchannels it also writes to your own channel, and from the root to everyone.
  let { id, server }: { id: number; server: string } = $props();
  const channel = $derived(session.channel(id));
  const own = $derived(session.self?.channelId === id);
  const nested = $derived(session.childrenOf(id).length > 0);
  // Your own channel alone has its chat, and the root's entry says everyone
  // svelte-ignore state_referenced_locally
  let include = $state(id === 0 || own);
  const tree = $derived(include && (nested || id === 0));
  const target = $derived(`${tree ? 'tree' : 'ch'}:${id}`);
  let problem = $state('');
  const close = () => { ui.channelMessage = null; };

  // Gone when it does not apply any more: another server, disconnected, channel removed or now a text channel
  $effect(() => {
    if (session.server?.id !== server || session.status !== 'connected' || !channel || session.isText(id)) close();
  });

  function sent() {
    // A message to a tree shows in your chat, as one to your own channel does
    if (!tree) {
      if (own) session.selectView(`ch:${id}`);
      else session.sentToChannel(id);
    }
    close();
  }
</script>

{#if channel}
  <Modal title={t('menu.sendToChannelTitle', { name: session.viewTitle(target) })} onclose={close} width={560}>
    {#if tree || !own}<p class="help">{!tree ? t('menu.sendToChannelText') : id === 0 ? t('tree.messageAllText') : t('tree.messageText')}</p>{/if}
    <Composer {target} placeholder={t('chat.placeholder', { target: tree ? session.viewTitle(target) : `#${session.viewTitle(target)}` })}
      onsent={sent} onproblem={text => (problem = text)} />
    {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
    {#if nested}
      <!-- A file being read keeps the target it was sent to -->
      <label class="check"><input type="checkbox" bind:checked={include} disabled={session.preparing.some(p => p.key === target)} /> {t('tree.include')}</label>
    {/if}
  </Modal>
{/if}

<style>
  .help { color: var(--text-dim); margin: 0 0 12px; }
  .problem { color: var(--danger); font-size: 13px; margin: 8px 0 0; }
</style>
