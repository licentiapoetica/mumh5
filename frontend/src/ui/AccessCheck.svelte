<script lang="ts">
  import { permissionGroupName, permissionName } from '../lib/access-labels.ts';
  import Icon from './Icon.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { PERM, type AclEntry } from '../core/client.ts';
  import { PERMISSION_GROUPS, explain, type AccessLevel, type Person } from '../core/access.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let { levels, isRoot, dirty, ruleLabel }: {
    levels: AccessLevel[] | null;
    isRoot: boolean;
    dirty: boolean;
    ruleLabel: (r: AclEntry) => string;
  } = $props();

  const VERBS: Record<number, () => string> = {
    [PERM.Traverse]: () => t('verb.traverse'), [PERM.Enter]: () => t('verb.enter'), [PERM.Speak]: () => t('verb.speak'),
    [PERM.Whisper]: () => t('verb.whisper'), [PERM.TextMessage]: () => t('verb.message'), [PERM.Listen]: () => t('verb.listen'),
    [PERM.MuteDeafen]: () => t('verb.mute'), [PERM.Move]: () => t('verb.move'), [PERM.Kick]: () => t('verb.kick'), [PERM.Ban]: () => t('verb.ban'),
    [PERM.ResetUserContent]: () => t('verb.reset'), [PERM.MakeChannel]: () => t('verb.create'),
    [PERM.MakeTempChannel]: () => t('verb.createTemp'), [PERM.LinkChannel]: () => t('verb.link'),
    [PERM.Register]: () => t('verb.register'), [PERM.SelfRegister]: () => t('verb.selfRegister'), [PERM.Write]: () => t('verb.admin')
  };

  const users = $derived(session.allUsers());
  const mine = session.client?.self?.session ?? -1;
  let picked = $state(mine);
  let bit = $state<number>(PERM.Enter);

  const user = $derived(users.find(u => u.session === picked) ?? users[0]);
  const parents = (id: number) => session.channel(id)?.parent;
  const person = $derived<Person | null>(user ? {
    userId: user.userId, hash: user.hash, channelId: user.channelId,
    // Only your own tokens are known
    tokens: user.session === mine ? session.ownTokens() : undefined
  } : null);
  const result = $derived(levels && person ? explain(levels, person, bit, parents) : null);

  const headline = $derived.by(() => {
    if (!result || !user) return '';
    const params = { name: user.name, action: VERBS[bit]?.() ?? '' };
    return result.verdict === 'allowed' ? t('check.can', params)
      : result.verdict === 'denied' ? t('check.cannot', params)
      : t('check.may', params);
  });

  const reason = $derived.by(() => {
    const r = result;
    if (!r) return '';
    if (r.superUser) return t('check.superUser');
    if (r.verdict === 'depends') return r.steps.length ? t('check.hidden') : t('check.unknown');
    if (r.blockedAt) return t('check.blocked', { channel: r.blockedAt });
    if (r.byBan) return t('check.byBan');
    if (r.byAdministrator) return t('check.byAdmin');
    const decides = r.steps.find(s => s.decides);
    if (decides) return t('check.decidedBy', { rule: ruleLabel(decides.rule), channel: decides.channel });
    return r.verdict === 'allowed' ? t('check.default') : t('check.noRule');
  });
</script>

<div class="picks">
  <div>
    <label for="check-who">{t('check.person')}</label>
    <select id="check-who" bind:value={picked}>
      {#each users as u (u.session)}<option value={u.session}>{u.name}{u.session === mine ? ` ${t('common.youMark')}` : ''}</option>{/each}
    </select>
  </div>
  <div>
    <label for="check-what">{t('check.action')}</label>
    <select id="check-what" bind:value={bit}>
      {#each PERMISSION_GROUPS as g (g.name)}
        <optgroup label={permissionGroupName(g.name)}>
          {#each g.items as p (p.bit)}<option value={p.bit}>{permissionName(p.bit)}{p.rootOnly && !isRoot ? ` ${t('check.serverMark')}` : ''}</option>{/each}
        </optgroup>
      {/each}
    </select>
  </div>
</div>

{#if !levels}
  <p class="dim">{t('check.loading')}</p>
{:else if result}
  <div class="answer {result.verdict}" role="status">
    <span class="mark"><Icon name={result.verdict === 'allowed' ? 'check' : result.verdict === 'denied' ? 'x' : 'info'} size={18} /></span>
    <div><strong>{headline}</strong><p>{reason}</p></div>
  </div>
  {#if result.steps.length}
    <h4>{t('check.rules')}</h4>
    <ol>
      {#each result.steps as s, i (i)}
        <li class:decides={s.decides}>
          <span class="effect {s.effect}"><Icon name={s.effect === 'allow' ? 'check' : 'x'} size={13} /></span>
          <span class="who">{ruleLabel(s.rule)}</span>
          <span class="where">{s.channel}</span>
          <span class="tag">{s.uncertain ? t('check.ifHas') : s.decides ? t('check.decides') : s.effect === 'allow' ? t('check.allows') : t('check.denies')}</span>
        </li>
      {/each}
    </ol>
  {/if}
  {#if result.incomplete}<p class="dim small">{t('check.incomplete')}</p>{/if}
  {#if dirty}<p class="dim small">{t('check.unsaved')}</p>{/if}
{/if}

<style>
  .picks { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
  .answer { display: flex; align-items: center; gap: 12px; margin-top: 16px; padding: 12px; background: var(--bg-2); border: 1px solid var(--line); }
  .mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; background: var(--bg-3); color: var(--text-dim); }
  .allowed .mark { background: color-mix(in srgb, var(--speaking) 30%, var(--bg-1)); color: var(--text); }
  .denied .mark { background: color-mix(in srgb, var(--danger) 32%, var(--bg-1)); color: var(--text); }
  .depends .mark { background: color-mix(in srgb, var(--warn) 28%, var(--bg-1)); color: var(--text); }
  strong { font-size: 15px; font-weight: 650; }
  .answer p { margin: 2px 0 0; font-size: 13px; color: var(--text-dim); }
  h4 { margin: 16px 0 6px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  ol { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); }
  li { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 4px 10px; font-size: 13px; }
  li + li { border-top: 1px solid var(--line); }
  li.decides { background: var(--bg-3); }
  .effect { flex: none; display: inline-flex; }
  .effect.allow { color: var(--speaking); }
  .effect.deny { color: var(--danger); }
  .who { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .where { flex: none; max-width: 40%; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag { flex: none; width: 92px; text-align: right; font-size: 12px; font-weight: 600; color: var(--text-dim); }
  .decides .tag { color: var(--text); }
  .dim { color: var(--text-dim); }
  .small { margin: 8px 0 0; font-size: 12px; }
</style>
