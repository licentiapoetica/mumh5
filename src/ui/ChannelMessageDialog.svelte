<script lang="ts">
  import Modal from './Modal.svelte';
  import Composer from './Composer.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // A voice channel you are not in has no chat (Murmur delivers its messages to the people inside),
  // so this is the composer alone: pictures, files, formatting and code work as in a chat.
  const req = $derived(ui.channelMessage);
  const channel = $derived(req ? session.channel(req.id) : undefined);
  const name = $derived(channel?.name || t('userBar.root'));
  const close = () => { ui.channelMessage = null; };

  // Gone when it does not apply any more: another server, disconnected, channel removed, or you are in it
  $effect(() => {
    if (!req) return;
    if (session.server?.id !== req.server || session.status !== 'connected' || !session.channel(req.id) || session.self?.channelId === req.id) close();
  });
</script>

{#if req && channel}
  <Modal title={t('menu.sendToChannelTitle', { name })} onclose={close} width={560}>
    <p class="help">{t('menu.sendToChannelText')}</p>
    <Composer target={`ch:${req.id}`} placeholder={t('chat.placeholder', { target: `#${name}` })}
      onsent={() => { session.sentToChannel(req.id); close(); }} />
  </Modal>
{/if}

<style>
  .help { color: var(--text-dim); margin: 0 0 12px; }
</style>
