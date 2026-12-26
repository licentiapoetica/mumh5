<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { RADIO, type FromAddon } from '../core/addon.ts';
  import { AddonSync } from '../core/addon-sync.ts';
  import { AddonPage, addons, setUpFrame } from '../lib/addons.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { playerWindow } from '../lib/player-window.svelte.ts';
  import { RadioPlayer } from '../lib/radio.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // The channel's current title in the add-on that plays it, kept at the media server's position.
  // It lives beside the app's views and only lies over the place the stage keeps free for it: moved
  // in the page a frame starts anew, so switching the server or opening Home would stop the sound;
  // there it sits small in the corner. When the picture is hidden it keeps its size, since a page
  // that is not rendered may stop; an add-on can ask to stay in sight, then it goes to the corner.
  // The separate player window has one of these too (windowed), which plays what belongs there; a
  // title starts anew when it changes windows and is brought back in step. Stations stay here.
  let { windowed = false }: { windowed?: boolean } = $props();
  const media = $derived(sessions.list.find(s => s.media.addon)?.media ?? null);
  const current = $derived(media?.addon ?? null);
  const addon = $derived(current && media!.addonAllowed ? addons.get(current.item.addon!.id) : undefined);
  // Stations play without a page
  const radio = $derived(!windowed && addon?.id === RADIO);
  const here = $derived(windowed === (!!media && playerWindow.source?.media === media) && (!windowed || playerWindow.awake));
  const src = $derived(addon && here && addon.id !== RADIO ? addons.address(addon) : '');

  let box = $state<HTMLElement>();
  let frame = $state<HTMLIFrameElement>();
  const loudness = $derived(media && current ? media.loudness(current.channel) : 0);

  let page: AddonPage | RadioPlayer | null = null;
  $effect(() => {
    if (!radio && (!src || !frame)) return;
    const node = frame, owner = untrack(() => media);
    const sync = new AddonSync(m => mine.send(m), (item, r) => media?.report(item, r), failed => { if (media) media.addonFailed = failed; });
    const heard = (m: FromAddon) => {
      if (m.type === 'ready') { mine.send({ type: 'volume', value: untrack(() => loudness) }); step(); }
      else if (m.type === 'state') sync.heard(m, performance.now());
      else if (m.type === 'failed') sync.gaveUp(m.item);
    };
    const mine = page = radio ? new RadioPlayer(heard) : new AddonPage(node!, new URL(src), heard);
    const step = () => untrack(() => {
      if (!mine.ready || !current || !media) return;
      const { item, status, channel } = current;
      sync.step({ item: item.id, key: item.addon!.key, status, position: media.position(channel), duration: item.duration, live: item.live }, performance.now());
    });
    const timer = setInterval(step, 500);
    // The page never answered: it is not there, or does not work
    const silent = setTimeout(() => { if (!mine.ready && media && current) { media.addonFailed = true; media.report(current.item.id, { failed: true }); } }, 20000);
    if (mine instanceof RadioPlayer) {
      const device = untrack(() => voice.settings.outputDevice);
      mine.setDevice(device === 'default' ? '' : device);
      if (owner) owner.radio = mine;
      heard({ type: 'ready' });
    } else node!.src = src;
    return () => {
      clearInterval(timer);
      clearTimeout(silent);
      mine.close();
      if (owner?.radio === mine) owner.radio = null;
      if (page === mine) page = null;
    };
  });
  $effect(() => { const value = loudness; if (page?.ready) page.send({ type: 'volume', value }); });

  // Over the stage's free place, in the corner, or out of sight
  let docked = $state(true);
  let hidden = $state(false);
  $effect(() => {
    if (!src || !box) return;
    // Frames of the window it is in: the other one may be out of sight
    const view = box.ownerDocument.defaultView ?? window;
    const node = box, stays = !!addon?.visible;
    let last = '', id = 0;
    const place = () => {
      id = view.requestAnimationFrame(place);
      const inApp = windowed || !sessions.homeShown && media === sessions.active?.media;
      const slot = inApp ? ui.addonSlot : null;
      const r = slot?.isConnected ? slot.getBoundingClientRect() : null;
      const free = r && r.width >= 200 && r.height > 0 ? r : null;
      const hide = !stays && (!!media?.hidden || (inApp && !free));
      const key = free ? [free.left, free.top, free.width, free.height].join() : hide ? 'hidden' : 'dock';
      if (key === last) return;
      last = key;
      docked = !free;
      hidden = !free && hide;
      node.style.cssText = free ? `left:${free.left}px;top:${free.top}px;width:${free.width}px;height:${free.height}px` : '';
    };
    place();
    return () => view.cancelAnimationFrame(id);
  });
  // A click in the frame takes the keyboard along; push to talk and shortcuts get it back once the pointer leaves
  $effect(() => {
    if (!src || !box) return;
    const node = box, back = () => { if (node.ownerDocument.activeElement === frame) frame?.blur(); };
    node.addEventListener('mouseleave', back);
    return () => node.removeEventListener('mouseleave', back);
  });
  $effect(() => {
    const node = src ? box : null;
    if (!node) return;
    ui.addonBox = node;
    return () => { if (ui.addonBox === node) ui.addonBox = null; };
  });
</script>

{#if src}
  <section class="addon" class:docked class:unseen={hidden} inert={hidden} bind:this={box} aria-label={addon?.name}>
    {#if docked}
      <div class="bar">
        <span>{current?.item.title}</span>
        <button class="icon-btn" title={t('cm.leave')} aria-label={t('cm.leave')} onclick={() => media?.leave()}><Icon name="x" size={14} /></button>
      </div>
    {/if}
    <iframe bind:this={frame} use:setUpFrame title={current?.item.title ?? addon?.name}></iframe>
  </section>
{/if}

<style>
  /* Under drawers, menus and dialogs, which start at 15 */
  .addon { position: fixed; z-index: 13; display: flex; flex-direction: column; background: #000; }
  .docked { z-index: 14; right: 16px; bottom: 96px; width: 356px; height: 232px; max-width: calc(100vw - 32px); border: 1px solid var(--line-strong); }
  .unseen { opacity: 0; pointer-events: none; z-index: -1; }
  .bar { flex: none; display: flex; align-items: center; height: 30px; padding: 0 2px 0 8px; font-size: 12px; color: var(--text-dim); background: var(--bg-1); }
  .bar span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar .icon-btn { width: 26px; height: 26px; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; }
</style>
