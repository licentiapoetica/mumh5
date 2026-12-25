<script lang="ts">
  import { passwordProblemText } from '../lib/access-labels.ts';
  import Modal from './Modal.svelte';
  import RichEditor from './RichEditor.svelte';
  import ChannelAccess from './ChannelAccess.svelte';
  import MediaSettings from './MediaSettings.svelte';
  import AccessCheck from './AccessCheck.svelte';
  import { effectivePermissions, type AccessLevel, type AccessTarget } from '../core/access.ts';
  import { session } from '../lib/session.svelte.ts';
  import { PERM, type ChannelAcl, type AclEntry, type AclGroup } from '../core/client.ts';
  import { sounds } from '../lib/audio/sounds.svelte.ts';
  import { isTextChannel, markText, stripMark } from '../core/text-signal.ts';
  import { parseAdmins, withAdmins } from '../core/admins.ts';
  import { parseRoles, withRoles } from '../core/roles.ts';
  import { channelPassword, passwordProblem, withPassword } from '../core/channel-password.ts';
  import { textChannels } from '../lib/text-channels.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  type Props =
    | { mode: 'create'; parent: number; onclose: () => void; tab?: undefined; id?: undefined }
    | { mode: 'edit'; id: number; tab?: 'general' | 'permissions' | 'groups' | 'media'; onclose: () => void; parent?: undefined };
  let props: Props = $props();

  // svelte-ignore state_referenced_locally
  const { mode, onclose } = props;
  // svelte-ignore state_referenced_locally
  const channelId = props.mode === 'edit' ? props.id : null;
  // svelte-ignore state_referenced_locally
  const parentId = props.mode === 'create' ? props.parent : null;
  const client = session.client;

  const channel = $derived(channelId != null ? session.channel(channelId) : undefined);
  const parent = $derived(session.channel(parentId ?? channel?.parent ?? 0));
  const isRoot = channelId === 0;

  // svelte-ignore state_referenced_locally
  let tab = $state<'general' | 'permissions' | 'check' | 'groups' | 'media'>(props.tab ?? 'general');
  let error = $state('');

  // ─── General ────────────────────────────────────────────────────────────────
  // svelte-ignore state_referenced_locally
  const initial = channelId != null ? session.channel(channelId) : undefined;
  let name = $state(initial?.name ?? '');
  // The editor never sees the text channel marker; it is put back when saving
  let description = $state(stripMark(initial?.description ?? ''));
  let textChannel = $state(isTextChannel(initial?.description ?? ''));
  // The marker is an HTML comment and the messages are plugin data
  const textPossible = textChannels.supported(sessions.active) && session.serverInfo?.config.allowHtml !== false;
  let position = $state(initial?.position ?? 0);
  let maxUsers = $state(initial?.maxUsers ?? 0);
  let temporary = $state(false);
  const canTemp = $derived(session.can(parentId ?? 0, PERM.MakeTempChannel) !== false);
  const canPermanent = $derived(session.can(parentId ?? 0, PERM.MakeChannel) !== false);
  $effect(() => { if (mode === 'create' && !canPermanent && canTemp) temporary = true; });

  // Links, applied on save. Adding needs Link on both channels; a removal goes through either side
  let links = $state<number[]>(initial ? [...initial.links] : []);
  let linkPick = $state('');
  const linkName = (id: number) => session.channel(id)?.name || t('userBar.root');
  const mayRemoveLink = (other: number) => channelId != null && (session.mayUnlink(channelId) !== false || session.mayUnlink(other) !== false);
  // Voice channels that could be linked, in name order
  const linkChoices = $derived(channelId == null ? [] : session.channelIds()
    .filter(id => id !== channelId && !links.includes(id) && !session.isText(id))
    .map(id => ({ id, name: linkName(id), may: session.mayLink(channelId, id) !== false }))
    .sort((a, b) => a.name.localeCompare(b.name)));
  function addLink() {
    const id = Number(linkPick);
    if (linkPick !== '' && !links.includes(id)) links = [...links, id];
    linkPick = '';
  }
  function saveLinks(ch: { links: Set<number> }): boolean {
    if (!client || channelId == null) return false;
    const add = links.filter(id => !ch.links.has(id));
    const remove = [...ch.links].filter(id => !links.includes(id));
    if (add.length || remove.length) {
      const here = session.mayUnlink(channelId) !== false;
      client.setLinks(channelId, add, here ? remove : []);
      if (!here) for (const id of remove) client.setLinks(id, [], [channelId]);
    }
    return add.length + remove.length > 0;
  }

  // Long descriptions arrive later; take them into the editor once they do
  const descPending = $derived(!!channel?.descriptionHash && !channel.description);
  let descLoaded = $state(!(initial?.descriptionHash && !initial?.description));
  $effect(() => {
    if (channelId != null && descPending) session.loadDescription(channelId);
    if (!descLoaded && channel?.description) { description = stripMark(channel.description); textChannel = isTextChannel(channel.description); descLoaded = true; }
  });

  // ─── ACL ────────────────────────────────────────────────────────────────────
  let acl = $state<ChannelAcl | null>(null);
  let aclDirty = $state(false);
  let selectedRule = $state(-1);
  let selectedGroup = $state('');
  let names = $state<Record<number, string>>({});
  let password = $state('');
  let savedPassword = '';
  let showPassword = $state(false);
  let advanced = $state(false);

  // Rules of the parent channels, for the checker and the warning about losing your own access
  const pathIds: number[] = [];
  for (let c: number | null | undefined = channelId; c != null; c = session.channel(c)?.parent) pathIds.unshift(c);
  const aboveIds = pathIds.slice(0, -1);
  // Murmur answers for a channel if you hold Write there or on its parent
  const readableIds = aboveIds.filter(id => {
    const up = session.channel(id)?.parent;
    return !!client?.can(id, PERM.Write) || (up != null && !!client?.can(up, PERM.Write));
  });
  let parentAcls = $state<Record<number, ChannelAcl>>({});
  let parentsAsked = false;
  let parentsGaveUp = $state(false);
  let parentsTimer: ReturnType<typeof setTimeout> | undefined;

  const offs: (() => void)[] = [];
  if (client && channelId != null) {
    offs.push(client.on('acl', a => {
      if (a.channelId !== channelId) {
        if (aboveIds.includes(a.channelId)) parentAcls = { ...parentAcls, [a.channelId]: a };
        return;
      }
      if (acl) return;
      acl = a;
      password = savedPassword = channelPassword(a);
      selectedRule = a.acls.findIndex(r => !r.inherited);
      selectedGroup = a.groups[0]?.name ?? '';
    }));
    offs.push(client.on('userNames', m => { names = Object.fromEntries(m); }));
    names = Object.fromEntries(client.registeredNames);
    client.queryAcl(channelId);
  }
  $effect(() => () => { offs.forEach(off => off()); clearTimeout(parentsTimer); });

  $effect(() => {
    // ACL messages are rate limited: ask only once the checker or the warning needs the answer
    if (!acl || (tab !== 'check' && !aclDirty) || parentsAsked || !client) return;
    parentsAsked = true;
    for (const id of readableIds) client.queryAcl(id);
    // The answers are rate limited; if one never comes, work with what the channel itself says
    if (readableIds.length) parentsTimer = setTimeout(() => { parentsGaveUp = true; }, 8000);
  });

  const userName = (id: number) => names[id] ?? t('channel.userNumber', { id });
  const touch = () => { aclDirty = true; };

  const plainAcl = $derived(acl ? ($state.snapshot(acl) as ChannelAcl) : null);
  const parentOf = (id: number) => session.channel(id)?.parent;

  // The path from the root with this channel's unsaved rules; null while still loading
  const levels = $derived.by((): AccessLevel[] | null => {
    const own = plainAcl;
    if (!own || channelId == null) return null;
    const here: AccessLevel = { channelId, name: channel?.name || t('userBar.root'), inheritAcls: own.inheritAcls, rules: own.acls.filter(r => !r.inherited), groups: own.groups };
    if (!aboveIds.length) return [here];
    if (!parentsGaveUp && readableIds.some(id => !parentAcls[id])) return null;
    if (aboveIds.every(id => parentAcls[id])) {
      return [...aboveIds.map(id => {
        const a = $state.snapshot(parentAcls[id]) as ChannelAcl;
        return { channelId: id, name: session.channel(id)?.name || t('userBar.root'), inheritAcls: a.inheritAcls, rules: a.acls, groups: a.groups };
      }), here];
    }
    const inherited = own.acls.filter(r => r.inherited).map(r => ({ ...r, inherited: false }));
    return [{ channelId: aboveIds[aboveIds.length - 1], name: t('channel.parents'), inheritAcls: true, rules: inherited, groups: [], partial: true }, here];
  });

  // Saving would take away the right to undo it
  const losesAdmin = $derived.by(() => {
    const me = client?.self;
    if (!aclDirty || !me || me.userId === 0 || channelId == null || !levels || levels.some(l => l.partial)) return false;
    if (!client?.can(channelId, PERM.Write)) return false;
    const person = { userId: me.userId, hash: me.hash, channelId: me.channelId, tokens: session.ownTokens(), strong: false };
    return !(effectivePermissions(levels, person, parentOf) & PERM.Write);
  });

  function changeAccess(next: ChannelAcl) {
    acl = next;
    selectedRule = next.acls.findIndex(r => !r.inherited);
    touch();
  }

  const AUDIENCES: Record<string, string> = $derived({ all: t('audience.all'), auth: t('audience.auth'), admin: t('audience.admin'), in: t('audience.in'), out: t('audience.out') });
  const audience = (g: string | null) => {
    if (g?.startsWith('#mk.')) return t('audience.key');
    if (g?.startsWith('#')) return t('audience.token');
    return session.roleName(g ?? '') ?? AUDIENCES[g ?? ''] ?? groupLabel(g);
  };
  const targetLabel = (target: AccessTarget) => target.userId != null ? userName(target.userId) : audience(target.group);
  const checkLabel = (r: AclEntry) => r.userId != null ? userName(r.userId) : audience(r.group);

  // Registered user id for a name, asked from the server
  function resolveName(raw: string): Promise<number | null> {
    const wanted = raw.trim().toLowerCase();
    const known = Object.entries(names).find(([, n]) => n.toLowerCase() === wanted);
    if (known) return Promise.resolve(Number(known[0]));
    if (!client || !wanted) return Promise.resolve(null);
    return new Promise(resolve => {
      const timer = setTimeout(() => { off(); resolve(null); }, 3000);
      const off = client.on('userNames', m => {
        for (const [id, n] of m) if (n.toLowerCase() === wanted) { clearTimeout(timer); off(); resolve(id); return; }
      });
      client.queryUsers({ names: [raw.trim()] });
    });
  }

  const PERMS: { bit: number; name: string; rootOnly?: boolean }[] = $derived([
    { bit: PERM.Write, name: t('acl.write') },
    { bit: PERM.Traverse, name: t('acl.traverse') },
    { bit: PERM.Enter, name: t('acl.enter') },
    { bit: PERM.Speak, name: t('perm.speak') },
    { bit: PERM.Whisper, name: t('perm.whisper') },
    { bit: PERM.TextMessage, name: t('acl.text') },
    { bit: PERM.Listen, name: t('perm.listen') },
    { bit: PERM.MuteDeafen, name: t('acl.muteDeafen') },
    { bit: PERM.Move, name: t('acl.move') },
    { bit: PERM.MakeChannel, name: t('acl.make') },
    { bit: PERM.MakeTempChannel, name: t('acl.makeTemp') },
    { bit: PERM.LinkChannel, name: t('acl.link') },
    { bit: PERM.Kick, name: t('acl.kick'), rootOnly: true },
    { bit: PERM.Ban, name: t('acl.ban'), rootOnly: true },
    { bit: PERM.Register, name: t('acl.register'), rootOnly: true },
    { bit: PERM.SelfRegister, name: t('perm.selfRegister'), rootOnly: true },
    { bit: PERM.ResetUserContent, name: t('acl.reset'), rootOnly: true }
  ]);
  const permList = $derived(PERMS.filter(p => !p.rootOnly || isRoot));
  const BUILTIN_GROUPS = ['all', 'auth', 'in', 'out', 'sub', 'admin'];
  const groupSuggestions = $derived([...new Set([...BUILTIN_GROUPS, ...(acl?.groups.map(g => g.name) ?? [])])]);

  // $<certhash> groups match one certificate; name them after the online user when we can
  function groupLabel(g: string | null): string {
    if (g?.startsWith('$')) {
      const u = session.allUsers().find(x => x.hash === g.slice(1));
      return u ? t('channel.certOf', { name: u.name }) : t('channel.certHash', { hash: g.slice(1, 9) });
    }
    return `@${g}`;
  }
  const ruleLabel = (r: AclEntry) => r.userId != null ? userName(r.userId) : groupLabel(r.group);
  const rule = $derived(acl && selectedRule >= 0 ? acl.acls[selectedRule] : null);
  let targetText = $state('');
  let targetKind = $state<'group' | 'user'>('group');
  $effect(() => {
    const r = rule;
    if (!r) return;
    targetKind = r.userId != null ? 'user' : 'group';
    targetText = r.userId != null ? userName(r.userId) : r.group ?? 'all';
  });

  function addRule() {
    if (!acl) return;
    acl.acls.push({ applyHere: true, applySubs: true, inherited: false, userId: null, group: 'all', grant: 0, deny: 0 });
    selectedRule = acl.acls.length - 1;
    touch();
  }

  function removeRule() {
    if (!acl || !rule || rule.inherited) return;
    acl.acls.splice(selectedRule, 1);
    selectedRule = Math.min(selectedRule, acl.acls.length - 1);
    touch();
  }

  // Rules are evaluated in order; only the channel's own rules can move, and not above inherited ones
  function moveRule(dir: -1 | 1) {
    if (!acl || !rule || rule.inherited) return;
    const to = selectedRule + dir;
    if (to < 0 || to >= acl.acls.length || acl.acls[to].inherited) return;
    [acl.acls[selectedRule], acl.acls[to]] = [acl.acls[to], acl.acls[selectedRule]];
    selectedRule = to;
    touch();
  }

  async function applyTarget() {
    if (!rule || rule.inherited) return;
    error = '';
    if (targetKind === 'group') {
      rule.userId = null;
      rule.group = targetText.trim().replace(/^@/, '') || 'all';
    } else {
      const id = await resolveName(targetText);
      if (id == null) { error = t('access.notRegistered', { name: targetText }); return; }
      rule.userId = id;
      rule.group = null;
    }
    touch();
  }

  function setBit(kind: 'grant' | 'deny', bit: number, on: boolean) {
    if (!rule || rule.inherited) return;
    const other = kind === 'grant' ? 'deny' : 'grant';
    rule[kind] = on ? rule[kind] | bit : rule[kind] & ~bit;
    if (on) rule[other] &= ~bit; // allow and deny exclude each other
    touch();
  }

  // ─── Groups ─────────────────────────────────────────────────────────────────
  const group = $derived(acl?.groups.find(g => g.name === selectedGroup) ?? null);
  let newGroup = $state('');
  let newMember = $state('');

  function addGroup() {
    const n = newGroup.trim().replace(/^@/, '');
    if (!acl || !n || acl.groups.some(g => g.name === n)) return;
    acl.groups.push({ name: n, inherited: false, inherit: true, inheritable: true, add: [], remove: [], inheritedMembers: [] });
    selectedGroup = n;
    newGroup = '';
    touch();
  }

  function deleteGroup() {
    if (!acl || !group || group.inherited) return;
    acl.groups = acl.groups.filter(g => g !== group);
    selectedGroup = acl.groups[0]?.name ?? '';
    touch();
  }

  async function addMember() {
    if (!group) return;
    error = '';
    const id = await resolveName(newMember);
    if (id == null) { error = t('access.notRegistered', { name: newMember }); return; }
    if (!group.add.includes(id)) group.add.push(id);
    group.remove = group.remove.filter(x => x !== id);
    newMember = '';
    touch();
  }

  function toggleInheritedMember(g: AclGroup, id: number) {
    g.remove = g.remove.includes(id) ? g.remove.filter(x => x !== id) : [...g.remove, id];
    touch();
  }

  // ─── Media player ──────────────────────────────────────────────────────────
  const mediaTab = $derived(mode === 'edit' && !textChannel && session.media.available
    && (session.can(channelId ?? 0, PERM.Write) !== false || !!session.media.channels[channelId ?? 0]?.rights.manage));
  let mediaPart = $state<{ save: () => Promise<boolean> }>();
  // Stays once opened, so another tab does not lose what was changed there
  let mediaOpened = $state(false);
  $effect(() => { if (tab === 'media') mediaOpened = true; });

  // ─── Save ───────────────────────────────────────────────────────────────────
  async function save() {
    if (!client) return;
    error = '';
    if (mediaPart && !(await mediaPart.save())) { tab = 'media'; return; }
    const passwordChanged = password !== savedPassword;
    const problem = passwordChanged ? passwordProblem(password) : null;
    if (problem) { error = passwordProblemText(problem); return; }
    // Its messages go to everyone on the server, so a password would protect nothing
    if (textChannel && password) { error = t('channel.textNoPassword'); return; }
    if (mode === 'create') {
      if (!name.trim()) { error = t('channel.needsName'); return; }
      if (password) session.passwordForNewChannel(parentId!, name.trim(), password);
      client.createChannel(parentId!, name.trim(), { temporary, description: markText(description, textChannel), position, maxUsers });
      sounds.play('channelCreated');
      return onclose();
    }
    const ch = channel;
    if (!ch || channelId == null) return onclose();
    const fields: { name?: string; description?: string; position?: number; maxUsers?: number } = {};
    if (!isRoot && name.trim() && name.trim() !== ch.name) fields.name = name.trim();
    // An untouched description may not start with the marker; that alone is no change
    const changed = description !== stripMark(ch.description) || textChannel !== isTextChannel(ch.description);
    if (descLoaded && changed) fields.description = withRoles(withAdmins(markText(description, textChannel), parseAdmins(ch.description)), parseRoles(ch.description));
    if (position !== ch.position) fields.position = Number(position) || 0;
    if (maxUsers !== ch.maxUsers) fields.maxUsers = Number(maxUsers) || 0;
    if (Object.keys(fields).length) client.updateChannel(channelId, fields);
    const linksChanged = !textChannel && saveLinks(ch);
    const saveRules = !!acl && (aclDirty || passwordChanged);
    if (acl && saveRules) {
      const rules = $state.snapshot(acl) as ChannelAcl;
      client.saveAcl(passwordChanged ? withPassword(rules, password) : rules);
      if (passwordChanged) session.rememberChannelPassword(password, savedPassword);
      // Who holds Write on root may have changed
      if (isRoot) session.refreshAdmins();
    }
    if (Object.keys(fields).length || saveRules || linksChanged) sounds.play('channelEdited');
    onclose();
  }

  const title = $derived(mode === 'create' ? t('channel.newIn', { parent: parent?.name || t('userBar.root') }) : t('channel.title', { name: channel?.name || t('userBar.root') }));
</script>

<Modal {title} {onclose} width={760}>
  {#if mode === 'edit'}
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'general'} class:active={tab === 'general'} onclick={() => (tab = 'general')}>{t('channel.general')}</button>
      <button role="tab" aria-selected={tab === 'permissions'} class:active={tab === 'permissions'} onclick={() => (tab = 'permissions')}>{t('channel.access')}</button>
      <button role="tab" aria-selected={tab === 'check'} class:active={tab === 'check'} onclick={() => (tab = 'check')} title={t('channel.checkHint')}>{t('channel.check')}</button>
      <button role="tab" aria-selected={tab === 'groups'} class:active={tab === 'groups'} onclick={() => (tab = 'groups')}>{t('channel.groups')}</button>
      {#if mediaTab || mediaOpened}<button role="tab" aria-selected={tab === 'media'} class:active={tab === 'media'} onclick={() => (tab = 'media')}>{t('cm.title')}</button>{/if}
    </div>
  {/if}

  {#if mediaOpened && channelId != null}
    <div hidden={tab !== 'media'}><MediaSettings bind:this={mediaPart} channel={channelId} groups={groupSuggestions} /></div>
  {/if}
  {#if tab === 'general'}
    <label for="ch-name">{t('common.name')}</label>
    <input id="ch-name" bind:value={name} disabled={isRoot} placeholder={t('channel.name')} />
    <label for="ch-desc">{t('common.description')}</label>
    {#if descLoaded}
      <RichEditor value={description} limit={session.htmlLimit} placeholder={t('channel.descriptionPlaceholder')} onchange={h => (description = h)} />
    {:else}
      <p class="dim">{t('channel.loadingDescription')}</p>
    {/if}
    <div class="row3">
      <div>
        <label for="ch-pos">{t('channel.position')}</label>
        <input id="ch-pos" type="number" bind:value={position} />
      </div>
      <div>
        <label for="ch-max">{t('channel.userLimit')}</label>
        <input id="ch-max" type="number" min="0" bind:value={maxUsers} />
      </div>
      {#if mode === 'create'}
        <label class="check"><input type="checkbox" bind:checked={temporary} disabled={!canTemp || !canPermanent} /> {t('channel.temporary')}</label>
      {/if}
    </div>
    {#if !isRoot}
      <label for="ch-password" title={t('channel.passwordHint')}>{t('common.password')}</label>
      <div class="target">
        <input id="ch-password" type={showPassword ? 'text' : 'password'} bind:value={password} autocomplete="new-password"
          disabled={(mode === 'edit' && !acl) || (textChannel && !password)}
          placeholder={mode === 'edit' && !acl ? t('common.loading') : textChannel ? t('channel.noTextPassword') : t('channel.noPassword')}
          title={t('channel.passwordHint')} />
        <button class="btn" type="button" onclick={() => (showPassword = !showPassword)}>{showPassword ? t('common.hide') : t('common.show')}</button>
      </div>
      <label class="check top" title={t('channel.textHint')}>
        <input type="checkbox" bind:checked={textChannel} disabled={!textPossible} /> {t('channel.textChannel')}
      </label>
      {#if !textPossible}<p class="dim small">{t('channel.textNeeds')}</p>{/if}
    {/if}
    {#if mode === 'edit' && !textChannel}
      <h4 title={t('links.help')}>{t('links.title')}</h4>
      {#if links.length}
        <ul class="members links">
          {#each links as id (id)}
            <li><span>{linkName(id)}</span>
              <button class="link danger" disabled={!mayRemoveLink(id)} title={mayRemoveLink(id) ? undefined : t('links.needsOne')}
                aria-label={t('links.removeOf', { name: linkName(id) })} onclick={() => (links = links.filter(x => x !== id))}>{t('common.remove')}</button></li>
          {/each}
        </ul>
      {:else}
        <p class="dim small">{t('links.none')}</p>
      {/if}
      <div class="target">
        <select class="pick" aria-label={t('links.add')} bind:value={linkPick} title={t('links.help')}>
          <option value="">{t('links.add')}</option>
          {#each linkChoices as c (c.id)}
            <option value={String(c.id)} disabled={!c.may}>{c.may ? c.name : t('links.noPermission', { name: c.name })}</option>
          {/each}
        </select>
        <button class="btn" type="button" disabled={linkPick === ''} onclick={addLink}>{t('links.addButton')}</button>
      </div>
    {/if}
    <p class="dim small">{t('channel.positionHelp')}</p>
  {:else if tab === 'media'}
    <!-- Kept by the media server, not by Mumble; saved together with the rest -->
  {:else if !acl}
    <p class="dim">{t('channel.loadingPermissions')}</p>
  {:else if tab === 'permissions'}
    <label class="check top"><input type="checkbox" bind:checked={acl.inheritAcls} onchange={touch} /> {t('channel.inheritRules')}</label>
    {#if !advanced && plainAcl}
      <ChannelAccess acl={plainAcl} {isRoot} label={targetLabel} resolve={resolveName} onchange={changeAccess} onadvanced={() => (advanced = true)} />
    {:else}
    <div class="advanced"><button type="button" class="link" onclick={() => (advanced = false)}>{t('channel.simpleView')}</button></div>
    <div class="split">
      <div class="listcol">
        <ul class="list" role="listbox" aria-label={t('channel.rules')}>
          {#each acl.acls as r, i (i)}
            <li>
              <button role="option" aria-selected={i === selectedRule} class:sel={i === selectedRule} class:inh={r.inherited} onclick={() => (selectedRule = i)}>
                <span>{ruleLabel(r)}</span>
                {#if r.inherited}<small>{t('channel.inherited')}</small>{/if}
              </button>
            </li>
          {:else}
            <li class="dim small pad">{t('channel.noRules')}</li>
          {/each}
        </ul>
        <div class="listbtns">
          <button class="btn" onclick={addRule}>{t('common.add')}</button>
          <button class="btn" disabled={!rule || rule.inherited} onclick={removeRule}>{t('common.remove')}</button>
          <button class="btn" disabled={!rule || rule.inherited} onclick={() => moveRule(-1)} aria-label={t('common.moveUp')}>{t('common.up')}</button>
          <button class="btn" disabled={!rule || rule.inherited} onclick={() => moveRule(1)} aria-label={t('common.moveDown')}>{t('common.down')}</button>
        </div>
      </div>
      <div class="detail">
        {#if rule}
          {#if rule.inherited}<p class="note">{t('channel.inheritedNote')}</p>{/if}
          <fieldset disabled={rule.inherited}>
            <div class="target">
              <select bind:value={targetKind} aria-label={t('channel.targetType')}>
                <option value="group">{t('channel.group')}</option>
                <option value="user">{t('channel.user')}</option>
              </select>
              <input bind:value={targetText} list="ch-groups" aria-label={t('channel.target')} onchange={applyTarget}
                placeholder={targetKind === 'group' ? 'all, auth, in, admin...' : t('channel.registeredName')} />
              <datalist id="ch-groups">{#each groupSuggestions as g (g)}<option value={g}></option>{/each}</datalist>
            </div>
            <div class="applies">
              <label class="check"><input type="checkbox" bind:checked={rule.applyHere} onchange={touch} /> {t('channel.appliesHere')}</label>
              <label class="check"><input type="checkbox" bind:checked={rule.applySubs} onchange={touch} /> {t('channel.appliesSubs')}</label>
            </div>
            <table class="perms">
              <thead><tr><th>{t('channel.permission')}</th><th>{t('channel.allow')}</th><th>{t('channel.deny')}</th></tr></thead>
              <tbody>
                {#each permList as p (p.bit)}
                  <tr>
                    <td>{p.name}</td>
                    <td><input type="checkbox" aria-label={t('channel.allowNamed', { name: p.name })} checked={(rule.grant & p.bit) !== 0} onchange={e => setBit('grant', p.bit, e.currentTarget.checked)} /></td>
                    <td><input type="checkbox" aria-label={t('channel.denyNamed', { name: p.name })} checked={(rule.deny & p.bit) !== 0} onchange={e => setBit('deny', p.bit, e.currentTarget.checked)} /></td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </fieldset>
        {:else}
          <p class="dim">{t('channel.selectRule')}</p>
        {/if}
      </div>
    </div>
    {/if}
  {:else if tab === 'check'}
    <AccessCheck {levels} {isRoot} dirty={aclDirty} ruleLabel={checkLabel} />
  {:else}
    <div class="split">
      <div class="listcol">
        <ul class="list" role="listbox" aria-label={t('channel.groups')}>
          {#each acl.groups as g (g.name)}
            <li>
              <button role="option" aria-selected={g.name === selectedGroup} class:sel={g.name === selectedGroup} onclick={() => (selectedGroup = g.name)}>
                <span>@{g.name}</span>
                {#if g.inherited}<small>{t('channel.inherited')}</small>{/if}
              </button>
            </li>
          {:else}
            <li class="dim small pad">{t('channel.noGroups')}</li>
          {/each}
        </ul>
        <div class="listbtns">
          <input bind:value={newGroup} placeholder={t('channel.newGroup')} aria-label={t('channel.newGroupName')} onkeydown={e => { if (e.key === 'Enter') addGroup(); }} />
          <button class="btn" onclick={addGroup} disabled={!newGroup.trim()}>{t('common.add')}</button>
          <button class="btn" disabled={!group || group.inherited} onclick={deleteGroup}>{t('common.delete')}</button>
        </div>
      </div>
      <div class="detail">
        {#if group}
          <label class="check"><input type="checkbox" bind:checked={group.inherit} onchange={touch} /> {t('channel.includeParent', { name: group.name })}</label>
          <label class="check"><input type="checkbox" bind:checked={group.inheritable} onchange={touch} /> {t('channel.inheritable')}</label>
          <h4>{t('channel.addedHere')}</h4>
          <ul class="members">
            {#each group.add as id (id)}
              <li><span>{userName(id)}</span><button class="link danger" onclick={() => { group.add = group.add.filter(x => x !== id); touch(); }}>{t('common.remove')}</button></li>
            {:else}
              <li class="dim small">{t('channel.nobody')}</li>
            {/each}
          </ul>
          <div class="target">
            <input bind:value={newMember} placeholder={t('channel.registeredName')} aria-label={t('channel.memberName')} onkeydown={e => { if (e.key === 'Enter') addMember(); }} />
            <button class="btn" onclick={addMember} disabled={!newMember.trim()}>{t('channel.addMember')}</button>
          </div>
          {#if group.inheritedMembers.length}
            <h4>{t('channel.inheritedMembers')}</h4>
            <ul class="members">
              {#each group.inheritedMembers as id (id)}
                {@const excluded = group.remove.includes(id)}
                <li><span class:struck={excluded}>{userName(id)}</span>
                  <button class="link" onclick={() => toggleInheritedMember(group, id)}>{excluded ? t('channel.includeAgain') : t('channel.excludeHere')}</button></li>
              {/each}
            </ul>
          {/if}
        {:else}
          <p class="dim">{t('channel.selectGroup')}</p>
        {/if}
      </div>
    </div>
  {/if}

  {#if losesAdmin}<p class="note lose">{t('channel.losesAdmin')}</p>{/if}
  {#if error}<p class="error">{error}</p>{/if}

  {#snippet footer()}
    <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
    <button class="btn primary" onclick={save}>{mode === 'create' ? t('channel.create') : t('common.save')}</button>
  {/snippet}
</Modal>

<style>
  .tabs { display: flex; gap: 2px; margin: 8px 0 4px; border-bottom: 1px solid var(--line); }
  .tabs button { padding: 8px 14px; color: var(--text-dim); font-weight: 600; }
  .tabs button.active { color: var(--text); box-shadow: inset 0 -2px 0 var(--accent); }
  .row3 { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; }
  .row3 > div { width: 140px; }
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 14px; color: var(--text); margin: 10px 0 0; }
  .check.top { margin-top: 12px; }
  .split { display: grid; grid-template-columns: 220px 1fr; gap: 14px; margin-top: 12px; }
  @media (max-width: 640px) { .split { grid-template-columns: 1fr; } }
  .list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); background: var(--bg-0); max-height: 340px; overflow-y: auto; }
  .list button { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; padding: 6px 10px; text-align: left; font-size: 14px; }
  .list button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .list { overflow-x: hidden; }
  .list button:hover { background: var(--bg-hover); }
  .list button.sel { background: var(--accent); color: var(--accent-text); }
  .list button.inh:not(.sel) { color: var(--text-dim); }
  .list small { font-size: 11px; opacity: 0.8; }
  .pad { padding: 8px 10px; }
  .listbtns { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
  .listbtns .btn { padding: 4px 10px; font-size: 13px; }
  .listbtns input { flex: 1 1 100%; }
  .detail { min-width: 0; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  fieldset:disabled { opacity: 0.6; }
  .target { display: flex; gap: 6px; }
  .target select { width: 100px; flex: none; }
  .target .pick { width: auto; flex: 1; min-width: 0; }
  .links button:disabled { color: var(--text-faint); }
  .applies { display: flex; gap: 16px; flex-wrap: wrap; }
  .perms { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
  .perms th { text-align: left; color: var(--text-faint); font-weight: 600; padding: 4px 6px; border-bottom: 1px solid var(--line); }
  .perms td { padding: 3px 6px; border-bottom: 1px solid var(--line); }
  .perms th:not(:first-child), .perms td:not(:first-child) { text-align: center; width: 60px; }
  .perms input { vertical-align: middle; }
  h4 { margin: 16px 0 6px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  .members { list-style: none; margin: 0 0 8px; padding: 0; }
  .members li { display: flex; justify-content: space-between; padding: 3px 0; font-size: 14px; }
  .struck { text-decoration: line-through; color: var(--text-faint); }
  .link { color: var(--link); font-size: 13px; }
  .link.danger { color: var(--danger); }
  .note { margin: 0 0 8px; font-size: 13px; color: var(--warn); }
  .note.lose { margin: 10px 0 0; }
  .advanced { display: flex; justify-content: flex-end; margin-top: 8px; }
  .dim { color: var(--text-dim); }
  .small { font-size: 12px; }
  .error { color: var(--danger); margin: 10px 0 0; }
</style>
