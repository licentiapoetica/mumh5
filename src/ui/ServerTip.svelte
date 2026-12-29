<script lang="ts">
  // What the server list's tooltip says about one server: live while connected, from the last ping otherwise
  import { sessions } from '../lib/session.svelte.ts';
  import type { SavedServer } from '../lib/settings.svelte.ts';
  import { serverState } from '../lib/server-menu.ts';
  import { peopleOn, serverStatus } from '../lib/server-status.svelte.ts';
  import { isWeb } from '../lib/native.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let { server }: { server: SavedServer } = $props();

  const live = $derived(sessions.byServer(server.id));
  const state = $derived(serverState(server.id));
  const connected = $derived(state === 'connected');
  const pinged = $derived(serverStatus.counts[server.id]);

  const status = $derived(
    connected ? t('creator.sampleConnected')
    : live?.reconnectDelay != null ? t('sidebar.waiting')
    : state === 'connecting' ? t('userBar.connecting')
    : t('userBar.notConnected'));
  const people = $derived.by(() => {
    const p = peopleOn(server.id);
    if (p) return p.maxUsers ? t('home.onlineOf', { n: p.users, total: p.maxUsers }) : t('home.online', { n: p.users });
    if (!(server.id in serverStatus.counts)) return t('about.checking');
    return isWeb ? t('home.noCount') : t('home.noAnswer');
  });
  const channel = $derived.by(() => {
    const id = connected ? live?.self?.channelId : undefined;
    return id == null ? '' : live?.channel(id)?.name || t('userBar.root');
  });
  const ping = $derived.by(() => {
    const ms = connected ? live?.rtt || undefined : pinged?.ping;
    return ms == null ? '' : ms < 1 ? t('home.underMs') : `${ms} ms`;
  });
  const version = $derived((connected && live?.serverInfo?.version) || pinged?.version || '');
</script>

<div class="name">{server.label || server.host}</div>
<div class="status"><span class="dot" class:on={connected}></span>{status}{#if connected && sessions.voiceId === server.id}, {t('rail.voice')}{/if}</div>
<dl>
  <dt>{t('appearance.people')}</dt><dd class="people">{people}</dd>
  {#if channel}<dt>{t('sound.group.channel')}</dt><dd>{channel}</dd>{/if}
  {#if ping}<dt>{t('rail.ping')}</dt><dd>{ping}</dd>{/if}
  {#if version}<dt>{t('common.version')}</dt><dd>{version}</dd>{/if}
  <dt>{t('common.address')}</dt><dd>{server.host}:{server.port}</dd>
</dl>

<style>
  .name { font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
  .status { display: flex; align-items: center; color: var(--text-dim); font-size: 12px; white-space: pre; }
  .dot { width: 7px; height: 7px; flex: none; margin-right: 6px; background: var(--text-faint); }
  .dot.on { background: var(--speaking); }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 14px; margin: 8px 0 0; padding-top: 8px; border-top: 1px solid var(--line); }
  dt { color: var(--text-faint); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .people { font-weight: 600; }
</style>
