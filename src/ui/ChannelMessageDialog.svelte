<script lang="ts">
  import { onDestroy } from 'svelte';
  import Modal from './Modal.svelte';
  import Composer from './Composer.svelte';
  import { session, sessions } from '../lib/session.svelte.ts';
  import { ui, type SentFiles } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // A voice channel you are not in has no chat (Murmur delivers its messages to the people inside),
  // so this is the composer alone: pictures, files, formatting and code work as in a chat.
  // With its subchannels it also writes to your own channel, and from the root to everyone. Never
  // ticked from the start: writing to that many people is a choice.
  let { id, server }: { id: number; server: string } = $props();
  const channel = $derived(session.channel(id));
  const own = $derived(session.self?.channelId === id);
  const nested = $derived(session.childrenOf(id).length > 0);
  let include = $state(false);
  const tree = $derived(include && nested);
  const target = $derived(`${tree ? 'tree' : 'ch'}:${id}`);
  let problem = $state('');
  const close = () => { ui.channelMessage = null; };

  // Gone when it does not apply any more: another server, disconnected, channel removed or now a text channel
  $effect(() => {
    if (session.server?.id !== server || session.status !== 'connected' || !channel || session.isText(id)) close();
  });

  // Files are read before they are sent, and by then this dialog may be closed, another one open or another
  // server shown. So what is needed then is kept from the start, and only this dialog is ever closed
  const at = sessions.active;
  // svelte-ignore state_referenced_locally
  const channelId = id;
  let open = true;
  onDestroy(() => { open = false; });

  function sent(files?: SentFiles) {
    const key = files?.key ?? target;
    // A message to a tree shows in your chat, as one to your own channel does. Only right at the click is
    // that chat opened
    if (key === `ch:${channelId}` && files?.sent !== 0) {
      if (at.self?.channelId !== channelId) at.sentToChannel(channelId);
      else if (!files) at.selectView(`ch:${channelId}`);
      else if (at.view !== key) at.sentToChannel(channelId);
    }
    if (open && (!files || files.all)) close();
  }

  function notSent(text: string): boolean {
    if (open) problem = text;
    return open;
  }
</script>

{#if channel}
  <Modal title={t('menu.sendToChannelTitle', { name: session.viewTitle(target) })} onclose={close} width={560}>
    {#if tree || !own}<p class="help">{!tree ? t('menu.sendToChannelText') : id === 0 ? t('tree.messageAllText') : t('tree.messageText')}</p>{/if}
    <Composer {target} placeholder={t('chat.placeholder', { target: tree ? session.viewTitle(target) : `#${session.viewTitle(target)}` })}
      onsent={sent} onproblem={notSent} />
    {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
    {#if nested}
      <!-- A file being read keeps the target it was sent to -->
      <label class="check"><input type="checkbox" bind:checked={include} disabled={session.preparing.some(p => p.key === target)} /> {t('tree.include')}</label>
    {/if}
  </Modal>
{/if}

<style>
  .help { color: var(--text-dim); margin: 0 0 12px; }
  .problem { white-space: pre-line; color: var(--danger); font-size: 13px; margin: 8px 0 0; }
</style>
