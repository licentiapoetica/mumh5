<script lang="ts">
  import { statusText } from '../lib/status-text.ts';
  import Modal from './Modal.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { mumpeerSupported } from '../lib/native.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let { onclose }: { onclose: () => void } = $props();

  const info = $derived(session.serverInfo);
  const server = $derived(session.server);
  const cert = $derived(session.serverCert);
  const voice = $derived(session.voiceTransport);
</script>

<Modal title={t('userBar.serverInfo')} {onclose} width={520}>
  {#if info && server}
    <h3>{t('access.group.server')}</h3>
    <dl>
      <dt>{t('common.address')}</dt><dd class="mono">{server.host}:{server.port}</dd>
      <dt>{t('common.version')}</dt><dd>{info.version || t('common.unknown')}</dd>
      <dt>{t('appearance.people')}</dt><dd>{info.config.maxUsers ? t('stats.of', { n: info.users, total: info.config.maxUsers }) : info.users}</dd>
      <dt>{t('sound.group.channels')}</dt><dd>{info.channels}</dd>
    </dl>

    <h3>{t('stats.connection')}</h3>
    <dl>
      <dt>Ping (TCP)</dt><dd>{session.rtt ? `${session.rtt} ms` : t('common.na')}</dd>
      <dt>{t('settings.tab.voice')}</dt><dd>{voice.udp ? `${t('info.udp')}${voice.rtt ? `, ${Math.round(voice.rtt)} ms` : ''}` : t('info.tcp')}</dd>
      {#if mumpeerSupported()}
        <dt>{t('info.mumpeer')}</dt>
        <dd>
          {statusText(session.mumpeer.status)}
          {#if session.mumpeer.enabled && session.mumpeer.canTrust}
            <button class="btn small" onclick={() => session.mumpeer.trust()}>{t('info.trustRelay')}</button>
          {/if}
          {#if session.mumpeer.hasPin}
            <button class="btn small" onclick={() => session.mumpeer.forget()}>{t('info.forgetRelay')}</button>
          {/if}
        </dd>
        {#if session.mumpeer.allows}<dt>{t('info.relayAllows')}</dt><dd>{session.mumpeer.allows}</dd>{/if}
      {/if}
      {#if session.media.host || session.media.skipped}
        <dt>{t('cm.server')}</dt><dd>{session.media.host || t('cm.skipped', { host: session.media.skipped })}</dd>
      {/if}
      <dt>{t('cert.certificate')}</dt><dd>{cert ? (cert.authorized ? t('info.trusted') : t('info.pinned')) : t('common.unknown')}</dd>
      {#if cert}<dt>SHA-256</dt><dd class="mono">{cert.fingerprint}</dd>{/if}
    </dl>

    <h3>{t('info.limits')}</h3>
    <dl>
      <dt>{t('info.bitrate')}</dt><dd>{info.maxBandwidth ? t('info.upTo', { n: Math.round(info.maxBandwidth / 1000) }) : t('common.unknown')}</dd>
      <dt>{t('info.messageLength')}</dt><dd>{info.config.messageLength ? t('info.characters', { n: info.config.messageLength }) : t('info.unlimited')}</dd>
      <dt>{t('info.imageMessages')}</dt><dd>{info.config.imageMessageLength ? t('info.characters', { n: info.config.imageMessageLength }) : t('info.unlimited')}</dd>
      <dt>{t('info.html')}</dt><dd>{info.config.allowHtml ? t('info.allowed') : t('info.notAllowed')}</dd>
    </dl>
  {/if}

  {#snippet footer()}
    <button class="btn primary" onclick={onclose}>{t('common.close')}</button>
  {/snippet}
</Modal>

<style>
  h3 { margin: 18px 0 6px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  h3:first-child { margin-top: 8px; }
  dl { display: grid; grid-template-columns: 130px 1fr; gap: 4px 12px; margin: 0; font-size: 14px; }
  dt { color: var(--text-faint); }
  dd { margin: 0; overflow-wrap: anywhere; user-select: text; }
  .mono { font: 12px var(--mono); }
  @media (max-width: 500px) { dl { grid-template-columns: 1fr; } dt { margin-top: 6px; } }
</style>
