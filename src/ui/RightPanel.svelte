<script lang="ts">
  import { stripProfileMarks } from '../core/banner.ts';
  import Icon from './Icon.svelte';
  import Avatar from './Avatar.svelte';
  import Members from './Members.svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { menu } from '../lib/menu.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { userMenu, changeNamePrompt} from '../lib/actions.ts';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { renderIncoming } from '../lib/html.ts';
  import { share } from '../lib/share.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let { onnavigate, onclose }: { onnavigate: () => void; onclose: () => void } = $props();

  const panel = $derived(session.panel);
  const user = $derived(panel.kind === 'user' ? session.user(panel.session) : undefined);
  const isSelf = $derived(!!user && user.session === session.self?.session);

  // A comment arrives later when it was only announced by hash; re-runs when the hash changes
  $effect(() => { if (user?.commentHash && !user.comment) session.loadComment(user.session); });

  const comment = $derived(user?.comment ? renderIncoming(stripProfileMarks(user.comment), store.trustedHosts).html : '');
  const pendingComment = $derived(!!user?.commentHash && !user.comment);

  // User-resizable width, remembered between sessions
  const MIN_W = 240, DEFAULT_W = 300;
  const maxW = () => Math.max(MIN_W, Math.min(900, window.innerWidth - 420));
  let width = $state(Math.max(MIN_W, Number(localStorage.getItem('mumh5.panelWidth')) || DEFAULT_W));


</script>

<aside class="panel" aria-label={t('common.details')} style:width="{width}px">
  <ResizeHandle bind:width edge="left" min={MIN_W} max={maxW} initial={DEFAULT_W} storageKey="mumh5.panelWidth" label={t('panel.resize')} />
  {#if panel.kind === 'members' || !user}
    <header><h2>{t('roles.members')}</h2><button class="icon-btn" onclick={onclose} aria-label={t('common.close')}><Icon name="x" size={18} /></button></header>
    <Members {onnavigate} />
  {:else if user}
    <header>
      <h2>{isSelf ? t('userBar.yourProfile') : t('panel.profile')}</h2>
      <button class="icon-btn" onclick={() => session.closePanel()} aria-label={t('common.close')}><Icon name="x" size={18} /></button>
    </header>
    <div class="body">
      <div class="who" role="presentation" oncontextmenu={e => menu.show(e, userMenu(user))}>
        <Avatar name={store.displayName(user)} size={56} speaking={voice.talking[user.session] || (isSelf && voice.transmitting)} src={session.avatar(user.session)} keep />
        <div class="who-text">
          <h3>{store.displayName(user)}</h3>
          <p class="where" title={t('panel.currentChannel')}><Icon name="channel" size={14} /><span>{session.channel(user.channelId)?.name || t('userBar.root')}</span></p>
          {#if store.displayName(user) !== user.name}<p class="dim small">{t('panel.account', { name: user.name })}</p>{/if}
          <p class="flags">
            {#if user.selfMute || user.mute}<span>{user.mute ? t('panel.flag.serverMuted') : t('panel.flag.muted')}</span>{/if}
            {#if user.selfDeaf || user.deaf}<span>{user.deaf ? t('panel.flag.serverDeafened') : t('panel.flag.deafened')}</span>{/if}
            {#if user.prioritySpeaker}<span>{t('panel.flag.priority')}</span>{/if}
            {#if user.recording}<span class="bad">{t('panel.flag.recording')}</span>{/if}
          </p>
        </div>
      </div>

      {#if session.sharing[user.session]}
        <div class="sharing">
          <Icon name={session.sharing[user.session]} size={16} />
          <span>{isSelf ? (session.sharing[user.session] === 'camera' ? t('share.yourCamera') : t('share.yourScreen')) : session.sharing[user.session] === 'camera' ? t('profile.theirCamera') : t('profile.theirScreen')}</span>
          {#if isSelf}<button class="btn" onclick={() => share.stop()}>{t('stage.stopSharing')}</button>
          {:else if share.watchOf(user.session)}<button class="btn" onclick={() => share.unwatch(user.session)}>{t('stage.stopWatching')}</button>
          {:else}<button class="btn primary" disabled={session.sharing[user.session] === 'screen' && !share.screenSupported(sessions.active)} onclick={() => share.watch(sessions.active, user.session)}>{t('profile.watch')}</button>{/if}
        </div>
      {/if}

      {#if isSelf}
        <div class="actions"><button class="btn" onclick={() => changeNamePrompt(user)}>{t('profile.changeName')}</button></div>
      {/if}

      <h4>{t('common.description')}</h4>
      {#if comment}
        <div class="html">{@html comment}</div>
      {:else if pendingComment}
        <p class="dim">{t('channel.loadingDescription')}</p>
      {:else}
        <p class="dim">{isSelf ? t('profile.noOwnDescription') : t('profile.noDescription')}</p>
      {/if}
      {#if isSelf}<div class="actions"><button class="btn" onclick={() => (ui.profileEdit = true)}>{t('profile.edit')}</button></div>{/if}


      {#if !isSelf}
        <div class="actions">
          <button class="btn primary" onclick={() => { session.selectView(`dm:${user.session}`); onnavigate(); }}>{t('profile.message')}</button>
          <button class="btn" onclick={e => menu.show(e, userMenu(user))}>{t('common.more')}</button>
        </div>
      {/if}
    </div>
  {/if}
</aside>

<style>
  .sharing { display: flex; align-items: center; gap: 8px; margin-top: 12px; padding: 8px 10px; font-size: 13px; color: var(--speaking); border: 1px solid var(--line); background: var(--bg-0); }
  .sharing span { flex: 1; min-width: 0; color: var(--text); }
  .sharing .btn { padding: 4px 10px; font-size: 12px; }
  .panel { position: relative; max-width: 100%; height: 100%; flex: none; display: flex; flex-direction: column; background: var(--bg-1); border-left: 1px solid var(--line); min-height: 0; }
  header { height: var(--header-h); flex: none; display: flex; align-items: center; gap: 8px; padding: 0 10px 0 16px; border-bottom: 1px solid var(--line); color: var(--text-dim); }
  h2 { flex: 1; min-width: 0; margin: 0; font-size: 15px; font-weight: 650; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .body { flex: 1; overflow-y: auto; padding: 16px; }
  .dim { color: var(--text-dim); margin: 0; }
  .small { font-size: 13px; margin-top: 8px; }
  .html { overflow-wrap: anywhere; user-select: text; }
  .html :global(img) { max-width: 100%; }
  .html :global(p) { margin: 0 0 6px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; align-items: center; }
  .who { display: flex; gap: 14px; align-items: center; }
  .who-text { min-width: 0; }
  .where { display: flex; align-items: center; gap: 5px; margin: 3px 0 0; font-size: 13px; color: var(--text-dim); min-width: 0; }
  .where :global(svg) { flex: none; }
  .where span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  h3 { margin: 0; font-size: 18px; font-weight: 650; overflow-wrap: anywhere; }
  h4 { margin: 22px 0 8px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  .flags { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0 0; }
  .flags span { font-size: 11px; font-weight: 500; padding: 0 6px; line-height: 18px; background: var(--bg-3); color: var(--text-dim); }
  .flags .bad { background: color-mix(in srgb, var(--danger) 16%, transparent); color: var(--danger); }
</style>
