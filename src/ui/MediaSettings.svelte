<script lang="ts">
  import { MEDIA_RIGHTS, type MediaRight, type MediaSettings } from '../core/media-signal.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { mediaErrorText } from '../lib/media-server.svelte.ts';
  import { session } from '../lib/session.svelte.ts';

  // The media player's part of the channel dialog. The media server keeps these settings and
  // checks every one; saved by the dialog's Save.
  let { channel, groups }: { channel: number; groups: string[] } = $props();

  let s = $state<MediaSettings | null>(null);
  let rules = $state<Record<MediaRight, string>>({ listen: '', control: '', queue: '', source: '', manage: '' });
  let error = $state('');
  // svelte-ignore state_referenced_locally
  session.media.settings(channel).then(got => {
    s = got;
    for (const r of MEDIA_RIGHTS) rules[r] = got.rules[r].join(', ');
    saved = JSON.stringify(values());
  }, e => { error = mediaErrorText(e); });

  const NAMES: Record<MediaRight, string> = $derived({
    listen: t('cm.right.listen'), control: t('cm.right.control'), queue: t('cm.right.queue'), source: t('cm.right.source'), manage: t('cm.right.manage')
  });
  const suggestions = $derived([...groups.filter(g => g !== 'sub'), 'perm:Enter', 'perm:Speak', 'perm:MuteDeafen', 'perm:Move', 'perm:Write']);
  const split = (list: string) => list.split(',').map(x => x.trim().replace(/^@/, '')).filter(Boolean);

  function add(right: MediaRight, group: string) {
    if (group && !split(rules[right]).includes(group)) rules[right] = [...split(rules[right]), group].join(', ');
  }

  let saved = '';
  function values(): Partial<MediaSettings> {
    const { mayDelegate, channel: _channel, ...rest } = $state.snapshot(s!);
    return { ...rest, rules: Object.fromEntries(MEDIA_RIGHTS.filter(r => r !== 'manage' || mayDelegate).map(r => [r, split(rules[r])])) as Record<MediaRight, string[]> };
  }

  /** false: refused, and the reason shows here. Without a change the media server is not asked, so
      one that is away does not keep the rest of the dialog from being saved. */
  export async function save(): Promise<boolean> {
    if (!s) return true;
    error = '';
    const next = values(), text = JSON.stringify(next);
    if (text === saved) return true;
    try { await session.media.saveSettings(channel, next); saved = text; return true; }
    catch (e) { error = mediaErrorText(e); return false; }
  }
</script>

{#if s}
  <label class="check"><input type="checkbox" bind:checked={s.enabled} /> {t('cm.enable')}</label>
  <p class="help">{t('cm.enableHelp')}</p>
  <fieldset disabled={!s.enabled}>
    <label class="check"><input type="checkbox" bind:checked={s.audio} /> {t('cm.allowAudio')}</label>
    <label class="check"><input type="checkbox" bind:checked={s.video} /> {t('cm.allowVideo')}</label>
    <label class="check"><input type="checkbox" bind:checked={s.external} /> {t('cm.allowExternal')}</label>
    {#if session.media.features.includes('youtube')}
      <label class="check"><input type="checkbox" bind:checked={s.youtube} disabled={!s.external || !s.video} /> {t('cm.allowYoutube')}</label>
    {/if}
    <div class="pair">
      <label for="cm-default">{t('cm.defaultVolume')}<input id="cm-default" type="number" min="0" max={s.maxVolume} bind:value={s.defaultVolume} /></label>
      <label for="cm-max">{t('cm.maxVolume')}<input id="cm-max" type="number" min="0" max="100" bind:value={s.maxVolume} /></label>
    </div>
    <h4>{t('cm.rights')}</h4>
    <p class="help">{t('cm.rightsHelp')}</p>
    {#each MEDIA_RIGHTS as right (right)}
      <div class="rule">
        <label for="cm-{right}">{NAMES[right]}</label>
        <input id="cm-{right}" bind:value={rules[right]} disabled={right === 'manage' && !s.mayDelegate} autocomplete="off" />
        <select aria-label={t('cm.addGroup', { name: NAMES[right] })} value="" disabled={right === 'manage' && !s.mayDelegate}
          onchange={e => { add(right, e.currentTarget.value); e.currentTarget.value = ''; }}>
          <option value="">{t('common.add')}</option>
          {#each suggestions as g (g)}<option value={g}>{g}</option>{/each}
        </select>
      </div>
    {/each}
  </fieldset>
{:else if !error}
  <p class="help">{t('common.loading')}</p>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}

<style>
  .check { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; font-size: 14px; font-weight: 400; color: var(--text); }
  fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
  fieldset:disabled { opacity: 0.5; }
  .help { margin: 4px 0 0; font-size: 12px; color: var(--text-dim); }
  .pair { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 10px; }
  .pair label { width: 180px; }
  h4 { margin: 16px 0 4px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  .rule { display: grid; grid-template-columns: 170px 1fr 110px; align-items: center; gap: 8px; margin-top: 6px; }
  .rule label { margin: 0; }
  .error { margin: 10px 0 0; color: var(--danger); }
  @media (max-width: 560px) { .rule { grid-template-columns: 1fr 110px; } .rule label { grid-column: 1 / -1; } }
</style>
