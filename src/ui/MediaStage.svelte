<script lang="ts">
  import { mount, unmount } from 'svelte';
  import Icon from './Icon.svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import ZoomView from './ZoomView.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import { popupContent, raiseWindow } from '../lib/popup-look.ts';
  import { session } from '../lib/session.svelte.ts';

  // The picture of the channel's media player above the chat, or in a window of its own. The
  // sound does not come from here, so it goes on when the picture moves or is hidden.
  const media = $derived(session.media);
  const player = $derived(media.listening ? media.channels[media.listening.channel] : undefined);
  const visible = $derived(!!media.picture && !media.hidden && player?.item?.kind === 'video' && player.status !== 'stopped');

  let frame = $state<HTMLElement>();
  let video = $state<HTMLVideoElement>();
  let height = $state(Number((() => { try { return localStorage.getItem('mumh5.mediaHeight'); } catch { return null; } })()) || 300);
  const maxHeight = () => Math.max(160, window.innerHeight - 320);

  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else frame?.requestFullscreen().catch(() => {});
  }
  const pip = () => { video?.requestPictureInPicture().catch(() => {}); };

  let popup: Window | null = null;
  let popped = $state(false);
  let view: ReturnType<typeof mount> | null = null;
  let dispose: (() => void) | null = null;
  const props = $state<{ stream: MediaStream | null; ondblclick?: () => void }>({ stream: null });
  function popOut() {
    if (popup && !popup.closed) return raiseWindow(popup, 'mumh5-media');
    const w = window.open('', 'mumh5-media', 'popup,width=960,height=600');
    // Refused by a pop-up blocker: the floating window needs no permission
    if (!w) return pip();
    popup = w;
    popped = true;
    const { content, dispose: done } = popupContent(w, 'mumh5-media');
    dispose = done;
    content.style.cssText += 'position:relative;display:flex;overflow:hidden;background:#000;user-select:none';
    props.stream = media.picture;
    props.ondblclick = () => { if (w.document.fullscreenElement) void w.document.exitFullscreen(); else content.requestFullscreen().catch(() => {}); };
    view = mount(ZoomView, { target: content, props });
    w.addEventListener('pagehide', () => { if (popup === w) closePopup(); });
  }
  function closePopup() {
    if (view) void unmount(view);
    view = null;
    dispose?.();
    dispose = null;
    popup = null;
    popped = false;
  }
  function popIn() { const w = popup; closePopup(); w?.close(); }
  $effect(() => {
    const stream = media.picture, title = player?.item?.title;
    if (!popped) return;
    if (!visible) return popIn();
    props.stream = stream;
    if (popup) popup.document.title = `${title} - mumh5`;
  });
  $effect(() => () => popIn());
</script>

{#if visible}
  <section class="media-stage" class:popped aria-label={t('cm.picture')} bind:this={frame} style:height={popped ? undefined : `${height}px`}>
    <div class="head">
      <Icon name="screen" size={16} />
      <span class="name">{player?.item?.title}</span>
      {#if popped}
        <button class="btn small" onclick={popIn}>{t('stage.bringBack')}</button>
      {:else}
        {#if document.pictureInPictureEnabled}<button class="icon-btn" title={t('media.pip')} aria-label={t('media.pip')} onclick={pip}><Icon name="copy" size={16} /></button>{/if}
        <button class="icon-btn" title={t('stage.popOut')} aria-label={t('stage.popOut')} onclick={popOut}><Icon name="popout" size={16} /></button>
        <button class="icon-btn" title={t('common.fullScreen')} aria-label={t('common.fullScreen')} onclick={fullscreen}><Icon name="expand" size={16} /></button>
      {/if}
      <button class="icon-btn" title={t('cm.hidePicture')} aria-label={t('cm.hidePicture')} onclick={() => media.showPicture(false)}><Icon name="x" size={16} /></button>
    </div>
    {#if !popped}
      <div class="pic"><ZoomView stream={media.picture} bind:video ondblclick={fullscreen} /></div>
      <ResizeHandle bind:width={height} edge="bottom" min={140} max={maxHeight} initial={300} storageKey="mumh5.mediaHeight" label={t('cm.resize')} />
    {/if}
  </section>
{/if}

<style>
  .media-stage { position: relative; flex: 0 1 auto; min-height: 140px; display: flex; flex-direction: column; background: #000; border-bottom: 1px solid var(--line); }
  .media-stage.popped { min-height: 0; }
  .head { flex: none; display: flex; align-items: center; gap: 6px; height: 36px; padding: 0 8px 0 12px; font-size: 13px; color: var(--text-dim); background: var(--bg-1); }
  .name { flex: 1; min-width: 0; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pic { position: relative; flex: 1; min-height: 0; display: flex; overflow: hidden; }
  .media-stage:fullscreen { height: 100% !important; }
</style>
