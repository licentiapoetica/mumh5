<script lang="ts">
  import { permissionGroupName, permissionHelp, permissionName } from '../lib/access-labels.ts';
  import { roleIconName, shownRoleName } from '../lib/role-labels.ts';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import RoleIcon from './RoleIcon.svelte';
  import { registerPrompt } from '../lib/actions.ts';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { makeRoleIcon } from '../lib/images.ts';
  import { PERM, type Channel, type ChannelAcl, type User } from '../core/client.ts';
  import { isInactive, lastChannelName, lastChannelOf, type RegisteredUser, type Registration } from '../core/registered.ts';
  import { PERMISSION_GROUPS, VOICE_BITS, adminsSilenced, cellValue, keepAdminVoice, setCell, type Cell } from '../core/access.ts';
  import { MAX_ROLES, MAX_ROLE_NAME, ROLE_COLORS, ROLE_ICONS, accessKeys, addKey, canHaveKeys, createRole, deleteRole, docFromRoles, forgetUser, isBuiltinRole, isFixedRole, newKeyCode, prepareRoles, removeKey, roleMembers, rolesFromAcl, roleTarget, roleTint, setMember, type RoleInfo } from '../core/roles.ts';
  import { dateLocale, t, tn } from '../lib/i18n.svelte.ts';

  type Tab = 'roles' | 'members' | 'keys';
  // write: everything. register: the members only, since the server gives the root rules to nobody without Write
  type Access = 'write' | 'register' | 'none';
  // windowed: in a window of its own (roles-window.svelte.ts). jump: a tab or person asked for while open
  let { tab: firstTab = 'roles', userId = null, onclose, windowed = false, jump = null }:
    { tab?: Tab; userId?: number | null; onclose: () => void; windowed?: boolean; jump?: { tab?: Tab; userId?: number | null } | null } = $props();

  const client = session.client;
  // svelte-ignore state_referenced_locally
  let tab = $state<Tab>(firstTab);
  let section = $state<'permissions' | 'display' | 'members'>('permissions');
  let fetched = $state.raw<ChannelAcl | null>(null);
  let acl = $state.raw<ChannelAcl | null>(null);
  let roles = $state.raw<RoleInfo[]>([]);
  let selected = $state('');
  // place: the last channel as it was when the list came
  let registered = $state.raw<(RegisteredUser & { place: Channel | null })[]>([]);
  let dirty = $state(false);
  let saving = $state(false);
  let error = $state('');
  let newName = $state('');
  let addName = $state('');
  let query = $state('');
  // svelte-ignore state_referenced_locally
  let person = $state<number | null>(userId);
  let keyRole = $state('');
  // The registration being asked about, and the one sent to the server
  let confirming = $state<number | null>(null);
  let removing: number | null = null;
  // Only people last seen this many days ago; 0 is everyone
  let idleDays = $state(0);
  let seenBefore = $state<number | null>(null);
  // Ticked people by id, with the name, since an id can go to someone else
  let ticked = $state.raw<ReadonlyMap<number, string>>(new Map());
  // The people a removal is being asked about, as listed in the question
  let asking = $state.raw<Registration[] | null>(null);
  let bulkBusy = $state(false);
  let bulkReport = $state.raw<string[]>([]);
  let copied = $state('');
  let picker = $state<HTMLInputElement>();
  let body = $state<HTMLDivElement>();
  // Null until the server has said what we may do
  let access = $state<Access | null>(null);
  const shownTab = $derived(access === 'register' ? 'members' : tab);
  const canRegister = $derived(access === 'write' || access === 'register');

  $effect(() => {
    if (!jump) return;
    tab = jump.tab ?? 'roles';
    if (jump.userId != null) { person = jump.userId; asking = null; }
  });

  const offs: (() => void)[] = [];
  if (client) {
    offs.push(client.on('acl', a => { if (a.channelId === 0 && !fetched && access === 'write') fetched = a; }));
    offs.push(client.on('userList', list => {
      registered = list.filter(u => u.id !== 0).sort((a, b) => a.name.localeCompare(b.name))
        .map(u => ({ ...u, place: lastChannelOf(u, client.channels) }));
      if (removing == null) return;
      // Still listed means the server refused
      if (!list.some(u => u.id === removing)) forget(removing);
      removing = null;
    }));
    // The client notes the time of leaving and puts it into the next list
    offs.push(client.on('userRemove', u => { if (u.userId != null) refreshSoon(300); }));
    offs.push(client.on('permissions', updateAccess));
    updateAccess();
  }

  function updateAccess() {
    const write = client?.can(0, PERM.Write), register = client?.can(0, PERM.Register);
    // After a change the server forgets first and answers a moment later
    if (!client || write == null || register == null) return;
    const now: Access = write ? 'write' : register ? 'register' : 'none';
    if (now === access) return;
    const listed = canRegister, unsaved = dirty;
    access = now;
    if (now === 'write') client.queryAcl(0);
    else {
      // Read again if Write comes back: these rules are not the current ones any more
      fetched = acl = null;
      roles = [];
      dirty = false;
      error = unsaved ? t('roles.changesLost') : '';
    }
    // Stay with the members if Write arrives later
    if (now === 'register') tab = 'members';
    if (now === 'none') { registered = []; confirming = asking = null; }
    else if (!listed) client.queryUserList();
  }

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  function refreshSoon(ms: number) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (canRegister) client?.queryUserList(); }, ms);
  }
  $effect(() => () => { offs.forEach(off => off()); clearTimeout(refreshTimer); });

  // The saved names and icons are in the root description, which may still be on its way
  const root = $derived(session.channel(0));
  const rootReady = $derived(!!root && (!root.descriptionHash || !!root.description));
  $effect(() => { if (root?.descriptionHash && !root.description) session.loadDescription(0); });
  $effect(() => {
    if (!fetched || !rootReady || acl) return;
    acl = fetched;
    roles = rolesFromAcl(fetched, session.roleDoc);
    selected = roles[0]?.g ?? '';
    keyRole = roles.find(r => canHaveKeys(fetched!, r.g))?.g ?? '';
  });

  const role = $derived(roles.find(r => r.g === selected) ?? null);
  const custom = $derived(roles.filter(r => !isBuiltinRole(r.g)));
  const nameOf = (id: number) => registered.find(u => u.id === id)?.name ?? client?.registeredNames.get(id) ?? t('channel.userNumber', { id });

  function change(next: ChannelAcl) {
    acl = next;
    roles = roles.map(r => ({ ...r, m: isBuiltinRole(r.g) ? [] : roleMembers(next, r.g) }));
    dirty = true;
    error = '';
  }

  function patch(values: Partial<RoleInfo>) {
    roles = roles.map(r => (r.g === selected ? { ...r, ...values } : r));
    dirty = true;
  }

  function setPermission(bit: number, value: Cell) {
    if (!acl || !role) return;
    const t = roleTarget(role.g);
    let next = setCell(acl, t, bit, value);
    // Administrator does not include voice; these keep admins from being silenced by accident
    if (isBuiltinRole(role.g) && value === 'deny' && VOICE_BITS.includes(bit) && adminsSilenced(next).includes(bit)) next = keepAdminVoice(next, [bit]);
    if (bit === PERM.Write && value === 'allow') {
      for (const v of VOICE_BITS) if (!cellValue(next, t, v)) next = setCell(next, t, v, 'allow');
    }
    change(next);
  }

  function move(g: string, by: -1 | 1) {
    const list = [...roles];
    const from = list.findIndex(r => r.g === g);
    const to = from + by;
    if (to < 0 || to >= custom.length) return;
    [list[from], list[to]] = [list[to], list[from]];
    roles = list;
    dirty = true;
  }

  function addRole() {
    const name = newName.trim().slice(0, MAX_ROLE_NAME);
    if (!acl || !name) return;
    if (custom.length >= MAX_ROLES) { error = t('roles.limit', { n: MAX_ROLES }); return; }
    const suffix = newKeyCode().slice(0, 4).toLowerCase();
    const made = createRole(acl, name, suffix);
    const entry: RoleInfo = { g: made.group, n: name, c: ROLE_COLORS[custom.length % ROLE_COLORS.length], i: 'shield', s: true, m: [] };
    roles = [...custom, entry, ...roles.filter(r => isBuiltinRole(r.g))];
    acl = made.acl;
    selected = made.group;
    section = 'permissions';
    newName = '';
    dirty = true;
    if (!keyRole) keyRole = made.group;
  }

  function removeRole() {
    if (!acl || !role || isFixedRole(role.g)) return;
    const gone = role.g;
    const next = deleteRole(acl, gone);
    roles = roles.filter(r => r.g !== gone);
    selected = roles[0]?.g ?? '';
    if (keyRole === gone) keyRole = roles.find(r => canHaveKeys(next, r.g))?.g ?? '';
    change(next);
  }

  async function pickIcon() {
    const file = picker?.files?.[0];
    if (picker) picker.value = '';
    if (!file) return;
    const icon = await makeRoleIcon(file);
    if (icon) { patch({ i: icon }); error = ''; } else error = t('roles.badPicture');
  }

  function addMember() {
    if (!acl || !role) return;
    const wanted = addName.trim().toLowerCase();
    const user = registered.find(u => u.name.toLowerCase() === wanted);
    if (!user) { error = t('access.notRegistered', { name: addName.trim() }); return; }
    change(setMember(acl, role.g, user.id, true));
    addName = '';
  }

  const guests = $derived(session.allUsers().filter(u => u.userId == null && u.name.toLowerCase().includes(query.trim().toLowerCase())));
  const personRoles = (id: number) => custom.filter(r => r.m.includes(id));
  const chosen = $derived(person != null ? registered.find(u => u.id === person) ?? null : null);

  function registerGuest(u: User) {
    registerPrompt(u, () => refreshSoon(900));
  }

  // Being online takes the place of the last seen time
  const online = $derived(new Map(session.allUsers().filter(u => u.userId != null).map(u => [u.userId!, u])));
  const shownPeople = $derived(registered.filter(u => u.name.toLowerCase().includes(query.trim().toLowerCase())
    && (seenBefore == null || isInactive(u, online, seenBefore))));
  const chosenSeen = $derived.by(() => {
    if (!chosen) return '';
    const here = online.get(chosen.id);
    if (here) return t('roles.onlineIn', { channel: session.channel(here.channelId)?.name || t('userBar.root') });
    void session.tick;
    const channel = client ? lastChannelName(chosen.place, client.channels) : null;
    const time = chosen.lastSeen == null ? null
      : new Date(chosen.lastSeen).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' });
    if (time) return channel ? t('roles.lastSeenIn', { time, channel }) : t('roles.lastSeen', { time });
    return channel ? t('roles.lastSeenWhere', { channel }) : t('roles.lastSeenUnknown');
  });
  const seenDay = (at: number) => new Date(at).toLocaleDateString(dateLocale(), { dateStyle: 'short' });

  // Not for yourself: it would end your own access
  const canUnregister = $derived.by(() => {
    void session.tick;
    return canRegister && !!chosen && chosen.id !== client?.self?.userId;
  });

  const IDLE_DAYS = [30, 90, 180, 365, 730];
  const ownId = $derived.by(() => { void session.tick; return client?.self?.userId ?? null; });
  const tickable = $derived(shownPeople.filter(u => u.id !== ownId));
  // Whoever the search or the filter hides is not part of it
  const picked = $derived(tickable.filter(u => ticked.get(u.id) === u.name));

  function showIdle(days: number) {
    idleDays = days;
    seenBefore = days ? Date.now() - days * 86_400_000 : null;
    ticked = new Map();
    asking = null;
  }

  function tick(people: Registration[], on: boolean) {
    const next = new Map(ticked);
    for (const u of people) if (on) next.set(u.id, u.name); else next.delete(u.id);
    ticked = next;
    asking = null;
    bulkReport = [];
  }

  async function unregisterAll(people: Registration[]) {
    asking = null;
    // Another server may be shown by now, or the permission gone
    if (bulkBusy || session.client !== client || !canRegister) return;
    bulkBusy = true;
    bulkReport = [];
    const outcome = await session.removeRegistrations(people, seenBefore);
    bulkBusy = false;
    if (!outcome) return;
    const { result, removed, kept, refused } = outcome;
    for (const p of removed) forget(p.id);
    const names = (list: Registration[]) => new Intl.ListFormat(dateLocale()).format(list.map(p => p.name));
    const report: string[] = [];
    if (result === 'unread') report.push(t('roles.bulkUnread'));
    if (removed.length) report.push(tn('roles.bulkRemoved', removed.length));
    if (kept.length) report.push(t('roles.bulkKept', { names: names(kept) }));
    if (refused.length) report.push(t('roles.bulkRefused', { names: names(refused) }));
    if (result === 'unconfirmed') report.push(t('roles.bulkUnconfirmed'));
    bulkReport = report;
    if (result !== 'unread') ticked = new Map();
  }

  function rename(u: RegisteredUser) {
    ui.prompt = {
      title: t('roles.renameTitle', { name: u.name }), label: t('roles.accountName'), confirm: t('common.rename'), initial: u.name, required: true,
      text: access === 'write' ? t('roles.renameText') : t('roles.renameTextOnly'),
      onsubmit: async value => {
        const name = value.trim();
        // Another server may be shown by now, or the permission gone
        if (!name || name === u.name || session.client !== client || !canRegister) return;
        error = '';
        const result = await session.renameRegistration(u.id, name);
        // The list shows the server's name either way
        if (result === 'refused') error = t('roles.renameRefused', { name, old: u.name });
        else if (result === 'unknown') error = t('roles.renameUnknown');
      }
    };
  }

  function unregister(id: number) {
    confirming = null;
    removing = id;
    session.removeRegistration(id);
  }

  // Other unsaved changes stay; only this person leaves them
  function forget(id: number) {
    if (person === id) person = null;
    if (!acl) return;
    acl = forgetUser(acl, id);
    roles = roles.map(r => ({ ...r, m: r.m.filter(m => m !== id) }));
  }

  const keys = $derived(acl? accessKeys(acl) : []);
  const keyRoles = $derived(acl ? custom.filter(r => canHaveKeys(acl!, r.g)) : []);
  const roleName = (g: string) => { const r = roles.find(x => x.g === g); return r ? shownRoleName(g, r.n) : g; };

  async function copyKey(token: string) {
    // The clipboard of the window this is in, which has the focus
    const view = body?.ownerDocument.defaultView ?? window;
    await view.navigator.clipboard.writeText(token).catch(() => {});
    copied = token;
  }

  const losesAdmin = $derived.by(() => {
    const me = client?.self;
    if (!dirty || !acl || !me || me.userId === 0 || !client?.can(0, PERM.Write)) return false;
    return !session.keepsRootWrite(prepareRoles(acl, roles));
  });

  async function save() {
    if (!acl || saving) return;
    saving = true;
    error = '';
    // The role data is written into this text, so it has to be here first
    const loaded = await session.whenRootLoaded();
    saving = false;
    // Write was taken away meanwhile
    if (!acl) return;
    if (!loaded) { error = t('roles.noDescription'); return; }
    const ready = prepareRoles(acl, roles);
    const problem = session.saveRoles(ready, docFromRoles(roles.map(r => ({ ...r, m: isBuiltinRole(r.g) ? [] : roleMembers(ready, r.g) }))));
    if (problem) { error = problem; return; }
    onclose();
  }
</script>

<Modal title={t('roles.title')} {onclose} width={940} height={700} {windowed} bind:body>
  {#if access === 'write'}
    <div class="top" role="tablist">
      <button role="tab" aria-selected={tab === 'roles'} class:on={tab === 'roles'} onclick={() => (tab = 'roles')}>{t('roles.roles')}</button>
      <button role="tab" aria-selected={tab === 'members'} class:on={tab === 'members'} onclick={() => (tab = 'members')}>{t('roles.members')}</button>
      <button role="tab" aria-selected={tab === 'keys'} class:on={tab === 'keys'} onclick={() => (tab = 'keys')}>{t('roles.keys')}</button>
    </div>
  {:else if access === 'register'}
    <p class="small only">{t('roles.membersOnly')}</p>
  {/if}

  {#if access === 'none'}
    <p class="dim">{t('roles.noAccess')}</p>
  {:else if !access || (access === 'write' && !acl)}
    <p class="dim">{t('roles.loading')}</p>
  {:else if acl && shownTab === 'roles'}
    <div class="split">
      <div class="list">
        <p class="small" title={t('roles.orderHint')}>{t('roles.higherWins')}</p>
        <ul aria-label={t('roles.roles')}>
          {#each roles as r, i (r.g)}
            <li class:sel={r.g === selected}>
              <button class="pick" aria-pressed={r.g === selected} onclick={() => (selected = r.g)}>
                <span class="ri" style:color={roleTint(r.c)}><RoleIcon role={r} size={16} /></span>
                <span class="rn" style:color={roleTint(r.c)}>{shownRoleName(r.g, r.n)}</span>
                {#if !isBuiltinRole(r.g)}<span class="count">{r.m.length}</span>{/if}
              </button>
              {#if !isBuiltinRole(r.g)}
                <button class="mv" aria-label={t('roles.moveUp', { name: r.n })} disabled={i === 0} onclick={() => move(r.g, -1)}><Icon name="arrow-up" size={13} /></button>
                <button class="mv" aria-label={t('roles.moveDown', { name: r.n })} disabled={i === custom.length - 1} onclick={() => move(r.g, 1)}><Icon name="arrow-down" size={13} /></button>
              {/if}
            </li>
          {/each}
        </ul>
        <div class="row">
          <input bind:value={newName} maxlength={MAX_ROLE_NAME} placeholder={t('roles.new')} aria-label={t('roles.newName')} onkeydown={e => { if (e.key === 'Enter') addRole(); }} />
          <button class="btn" disabled={!newName.trim()} onclick={addRole}>{t('common.add')}</button>
        </div>
      </div>

      {#if role}
        <div class="detail">
          <div class="head">
            <span class="big" style:color={roleTint(role.c)}><RoleIcon {role} size={24} /></span>
            <div class="title">
              <h3 style:color={roleTint(role.c)}>{shownRoleName(role.g, role.n)}</h3>
              <span class="small">{isBuiltinRole(role.g) ? t('roles.automatic') : tn('roles.memberCount', role.m.length)}</span>
            </div>
            {#if !isFixedRole(role.g)}<button class="btn danger" onclick={removeRole}>{t('roles.delete')}</button>{/if}
          </div>
          <div class="sub" role="tablist" aria-label={t('roles.sections')}>
            <button role="tab" aria-selected={section === 'permissions'} class:on={section === 'permissions'} onclick={() => (section = 'permissions')}>{t('roles.permissions')}</button>
            <button role="tab" aria-selected={section === 'display'} class:on={section === 'display'} onclick={() => (section = 'display')}>{t('roles.display')}</button>
            {#if !isBuiltinRole(role.g)}<button role="tab" aria-selected={section === 'members'} class:on={section === 'members'} onclick={() => (section = 'members')}>{t('roles.members')}</button>{/if}
          </div>

          {#if section === 'permissions' || (section === 'members' && isBuiltinRole(role.g))}
            <div class="perms">
              {#each PERMISSION_GROUPS as g (g.name)}
                <section>
                  <h4>{permissionGroupName(g.name)}</h4>
                  {#each g.items as p (p.bit)}
                    {@const v = cellValue(acl, roleTarget(role.g), p.bit)}
                    <div class="perm">
                      <span title={permissionHelp(p.bit)}>{permissionName(p.bit)}</span>
                      <span class="seg" role="group" aria-label={permissionName(p.bit)}>
                        <button class:deny={v === 'deny'} aria-pressed={v === 'deny'} aria-label={t('roles.permDeny', { name: permissionName(p.bit) })} onclick={() => setPermission(p.bit, 'deny')}><Icon name="x" size={13} /></button>
                        <button class:none={v === null} aria-pressed={v === null} aria-label={t('roles.permUnset', { name: permissionName(p.bit) })} onclick={() => setPermission(p.bit, null)}><span class="dash"></span></button>
                        <button class:allow={v === 'allow'} aria-pressed={v === 'allow'} aria-label={t('roles.permAllow', { name: permissionName(p.bit) })} onclick={() => setPermission(p.bit, 'allow')}><Icon name="check" size={13} /></button>
                      </span>
                    </div>
                  {/each}
                </section>
              {/each}
            </div>
            {#if cellValue(acl, roleTarget(role.g), PERM.Write) === 'allow'}
              <p class="warn">{t('roles.adminWarning')}</p>
            {/if}
          {:else if section === 'display'}
            <div class="look">
              <div>
                <label for="role-name">{t('common.name')}</label>
                <input id="role-name" value={role.n} maxlength={MAX_ROLE_NAME} oninput={e => patch({ n: e.currentTarget.value })} />
                <div class="lab">{t('common.color')}</div>
                <div class="swatches" role="group" aria-label={t('common.color')}>
                  <button class="swatch none" class:on={!role.c} aria-label={t('roles.noColor')} aria-pressed={!role.c} onclick={() => patch({ c: '' })}></button>
                  {#each ROLE_COLORS as c (c)}
                    <button class="swatch" class:on={role.c === c} style:background={c} aria-label={t('roles.colorNamed', { color: c })} aria-pressed={role.c === c} onclick={() => patch({ c })}></button>
                  {/each}
                </div>
              </div>
              <div>
                <div class="lab first">{t('roles.icon')}</div>
                <div class="icons" role="group" aria-label={t('roles.icon')}>
                  {#each ROLE_ICONS as i (i)}
                    <button class:on={role.i === i} style:color={roleTint(role.c)} aria-label={t('roles.iconNamed', { name: roleIconName(i) })} aria-pressed={role.i === i} onclick={() => patch({ i })}><Icon name={i} size={18} /></button>
                  {/each}
                  {#if role.i.startsWith('data:')}<button class="on" aria-label={t('roles.yourPicture')} aria-pressed="true"><RoleIcon {role} size={20} /></button>{/if}
                </div>
                <button class="btn upload" onclick={() => picker?.click()}>{t('roles.upload')}</button>
                <input bind:this={picker} type="file" accept="image/png,image/webp,image/jpeg,image/svg+xml,image/gif" hidden aria-label={t('roles.iconFile')} onchange={pickIcon} />
                <p class="small">{t('roles.scaled')}</p>
                <label class="check"><input type="checkbox" checked={role.s} onchange={e => patch({ s: e.currentTarget.checked })} /> {t('roles.showIcon')}</label>
              </div>
            </div>
          {:else}
            <div class="row">
              <input bind:value={addName} list="role-people" placeholder={t('roles.registeredUser')} aria-label={t('roles.addAMember')} onkeydown={e => { if (e.key === 'Enter') addMember(); }} />
              <datalist id="role-people">{#each registered.filter(u => !role?.m.includes(u.id)) as u (u.id)}<option value={u.name}></option>{/each}</datalist>
              <button class="btn" disabled={!addName.trim()} onclick={addMember}>{t('channel.addMember')}</button>
            </div>
            <ul class="people">
              {#each role.m as id (id)}
                <li><span>{nameOf(id)}</span><button class="link danger" aria-label={t('common.removeNamed', { name: nameOf(id) })} onclick={() => change(setMember(acl!, role!.g, id, false))}>{t('common.remove')}</button></li>
              {:else}
                <li class="dim">{t('channel.nobody')}</li>
              {/each}
            </ul>
          {/if}
        </div>
      {/if}
    </div>
  {:else if shownTab === 'members'}
    <div class="split wide">
      <div class="list">
        <input bind:value={query} placeholder={t('roles.search')} aria-label={t('roles.search')} disabled={bulkBusy} oninput={() => (asking = null)} />
        <select value={idleDays} title={t('roles.idleHelp')} aria-label={t('roles.idle')} disabled={bulkBusy} onchange={e => showIdle(Number(e.currentTarget.value))}>
          <option value={0}>{t('roles.idleAny')}</option>
          {#each IDLE_DAYS as n (n)}<option value={n}>{t('roles.idleDays', { n })}</option>{/each}
        </select>
        {#if tickable.length}
          <label class="all">
            <input type="checkbox" disabled={bulkBusy} checked={picked.length === tickable.length} indeterminate={picked.length > 0 && picked.length < tickable.length}
              onchange={e => tick(tickable, e.currentTarget.checked)} />
            {t('roles.selectAll', { n: tickable.length })}
          </label>
        {/if}
        <ul aria-label={t('roles.members')}>
          {#each shownPeople as u (u.id)}
            <li class:sel={u.id === person}>
              <input class="tick" type="checkbox" aria-label={t('roles.selectNamed', { name: u.name })} title={u.id === ownId ? t('roles.notYourself') : undefined}
                disabled={bulkBusy || u.id === ownId} checked={u.id !== ownId && ticked.get(u.id) === u.name} onchange={e => tick([u], e.currentTarget.checked)} />
              <button class="pick" aria-pressed={u.id === person} onclick={() => { person = u.id; confirming = null; }}>
                <span class="rn">{u.name}</span>
                {#if online.has(u.id)}<span class="count">{t('roles.online')}</span>{:else if u.lastSeen != null}<span class="count">{seenDay(u.lastSeen)}</span>{/if}
                <span class="mini">{#each personRoles(u.id).slice(0, 4) as r (r.g)}<span title={shownRoleName(r.g, r.n)} style:color={roleTint(r.c)}><RoleIcon role={r} size={13} /></span>{/each}</span>
              </button>
            </li>
          {:else}
            <li class="dim pad">{t('roles.noUsers')}</li>
          {/each}
        </ul>
        {#if guests.length}
          <h4>{t('roles.guests')}</h4>
          <ul aria-label={t('roles.guests')}>
            {#each guests as u (u.session)}
              <li class="guest"><span class="rn">{u.name}</span><button class="link" onclick={() => registerGuest(u)}>{t('common.register')}</button></li>
            {/each}
          </ul>
        {/if}
      </div>
      <div class="detail">
        {#if bulkReport.length}
          <div class="report" role="status">{#each bulkReport as line, i (i)}<p>{line}</p>{/each}</div>
        {/if}
        {#if bulkBusy}
          <p class="dim">{t('roles.bulkRemoving')}</p>
        {:else if asking}
          {@const people = asking}
          <h3>{tn('roles.bulkTitle', people.length)}</h3>
          <ul class="people names" aria-label={t('roles.bulkNames')}>{#each people as p (p.id)}<li>{p.name}</li>{/each}</ul>
          <p class="small">{access === 'write' ? t('roles.bulkQuestion') : t('roles.bulkQuestionOnly')}</p>
          {#if seenBefore != null}<p class="small">{t('roles.idleLimits')}</p>{/if}
          <div class="row ask">
            <button class="btn" onclick={() => (asking = null)}>{t('common.keep')}</button>
            <button class="btn danger" onclick={() => unregisterAll(people)}>{tn('roles.bulkConfirm', people.length)}</button>
          </div>
        {:else if picked.length}
          <div class="bulk">
            <span>{tn('roles.selected', picked.length)}</span>
            <button class="btn" onclick={() => tick(picked, false)}>{t('roles.clearSelection')}</button>
            <button class="btn danger" onclick={() => { asking = picked.map(({ id, name }) => ({ id, name })); confirming = null; bulkReport = []; }}>{t('roles.bulkUnregister')}</button>
          </div>
        {/if}
        {#if bulkBusy || asking}
          <!-- One thing at a time -->
        {:else if chosen}
          <h3>{chosen.name}</h3>
          <p class="small seen">{chosenSeen}</p>
          {#if acl}
            <p class="small">{t('roles.choose')}</p>
            <div class="toggles">
              {#each custom as r (r.g)}
                {@const on = r.m.includes(chosen.id)}
                <label class="toggle" class:on style:color={roleTint(r.c)}>
                  <input type="checkbox" checked={on} onchange={e => change(setMember(acl!, r.g, chosen!.id, e.currentTarget.checked))} />
                  <RoleIcon role={r} size={15} /> <span>{r.n}</span>
                </label>
              {/each}
            </div>
          {/if}
          {#if canRegister}
            <div class="registration">
              {#if canUnregister && confirming === chosen.id}
                <p class="small">{access === 'write' ? t('roles.unregisterQuestion', { name: chosen.name }) : t('roles.unregisterQuestionOnly', { name: chosen.name })}</p>
                <div class="row">
                  <button class="btn" onclick={() => (confirming = null)}>{t('common.keep')}</button>
                  <button class="btn danger" onclick={() => unregister(chosen!.id)}>{t('common.remove')}</button>
                </div>
              {:else}
                <div class="row">
                  <button class="btn" onclick={() => rename(chosen!)}>{t('roles.rename')}</button>
                  {#if canUnregister}<button class="btn danger" onclick={() => (confirming = chosen!.id)}>{t('roles.unregister')}</button>{/if}
                </div>
              {/if}
            </div>
          {/if}
        {:else if !picked.length}
          <p class="dim">{t('roles.select')}</p>
        {/if}
      </div>
    </div>
  {:else}
    <div class="keys">
      <p class="small">{t('roles.keysHelp')}</p>
      <div class="row">
        <select bind:value={keyRole} aria-label={t('roles.keyRole')} disabled={!keyRoles.length}>
          {#each keyRoles as r (r.g)}<option value={r.g}>{shownRoleName(r.g, r.n)}</option>{/each}
        </select>
        <button class="btn" disabled={!keyRole} onclick={() => change(addKey(acl!, keyRole, newKeyCode()))}>{t('roles.newKey')}</button>
      </div>
      {#if !keyRoles.length}<p class="dim">{t('roles.needRole')}</p>{/if}
      <ul class="people" aria-label={t('roles.keys')}>
        {#each keys as k (k.token)}
          <li>
            <span class="key"><code>{k.token}</code><small>{roleName(k.role)}</small></span>
            <span class="acts">
              <button class="btn" aria-label={t('roles.copyKey', { name: roleName(k.role) })} onclick={() => copyKey(k.token)}>{copied === k.token ? t('common.copied') : t('common.copy')}</button>
              <button class="btn" aria-label={t('roles.deleteKey', { name: roleName(k.role) })} onclick={() => change(removeKey(acl!, k.token))}>{t('common.delete')}</button>
            </span>
          </li>
        {:else}
          <li class="dim">{t('roles.noKeys')}</li>
        {/each}
      </ul>
      {#if keys.length && dirty}<p class="small">{t('roles.keysAfterSave')}</p>{/if}
    </div>
  {/if}

  {#snippet footer()}
    {#if losesAdmin}<p class="foot warn">{t('roles.losesAdmin')}</p>{:else if error}<p class="foot err">{error}</p>{/if}
    {#if access === 'register' || access === 'none'}
      <button class="btn" onclick={onclose}>{t('common.close')}</button>
    {:else}
      <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
      <button class="btn primary" disabled={!acl || !dirty || saving} onclick={save}>{t('common.save')}</button>
    {/if}
  {/snippet}
</Modal>

<style>
  .top, .sub { display: flex; flex-wrap: wrap; gap: 2px; border-bottom: 1px solid var(--line); }
  .top { margin: 8px 0 12px; }
  .top button, .sub button { padding: 8px 14px; font-weight: 600; color: var(--text-dim); }
  .sub button { padding: 7px 12px; font-size: 13px; }
  .top button.on, .sub button.on { color: var(--text); box-shadow: inset 0 -2px 0 var(--accent); }
  .split { display: grid; grid-template-columns: 250px minmax(0, 1fr); gap: 18px; }
  .split.wide { grid-template-columns: 300px minmax(0, 1fr); }
  @media (max-width: 760px) { .split, .split.wide { grid-template-columns: minmax(0, 1fr); } }
  .list { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  ul { list-style: none; margin: 0; padding: 0; }
  .list ul { border: 1px solid var(--line); background: var(--bg-0); max-height: 430px; overflow-y: auto; }
  .list li { display: flex; align-items: center; }
  .list li:hover { background: var(--bg-hover); }
  .list li.sel { background: var(--bg-active); }
  .pick { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; min-height: 38px; padding: 0 8px; text-align: left; font-size: 14px; }
  .ri { flex: none; display: inline-flex; color: var(--text-dim); }
  .rn { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
  .count { font-size: 12px; color: var(--text-dim); }
  .mini { display: inline-flex; gap: 3px; }
  .mini span { display: inline-flex; color: var(--text-dim); }
  .mv { flex: none; width: 24px; height: 28px; display: inline-flex; align-items: center; justify-content: center; color: var(--text-dim); }
  .mv:hover:not(:disabled) { color: var(--text); background: var(--bg-3); }
  .mv:disabled { opacity: 0.25; }
  .all { display: flex; align-items: center; gap: 8px; margin: 0; padding: 0 9px; font-size: 13px; font-weight: 400; color: var(--text-dim); }
  .tick { flex: none; margin: 0 0 0 8px; }
  .bulk { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
  .bulk span { flex: 1; font-size: 14px; }
  .ask, .names + .small + .small { margin-top: 10px; }
  .names { max-height: 300px; margin-bottom: 10px; overflow-y: auto; }
  .names li { min-height: 32px; overflow-wrap: anywhere; }
  .report { margin-bottom: 14px; font-size: 13px; overflow-wrap: anywhere; }
  .report p { margin: 0 0 4px; }
  .row { display: flex; gap: 6px; }
  .row input, .row select { flex: 1; min-width: 0; }
  .detail { min-width: 0; }
  .head { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
  .big { flex: none; width: 42px; height: 42px; display: inline-flex; align-items: center; justify-content: center; background: var(--bg-3); color: var(--text-dim); }
  .title { flex: 1; min-width: 0; }
  h3 { margin: 0; font-size: 18px; font-weight: 680; overflow-wrap: anywhere; }
  h4 { margin: 0 0 4px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  .list h4 { margin-top: 8px; }
  .perms { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 14px 24px; margin-top: 12px; }
  .perm { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 36px; border-bottom: 1px solid var(--line); font-size: 14px; }
  .seg { flex: none; display: inline-flex; padding-left: 1px; }
  .seg button { width: 36px; height: 28px; margin-left: -1px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--line-strong); background: var(--bg-0); color: var(--text-dim); }
  .seg button:hover { background: var(--bg-hover); color: var(--text); }
  .seg button.none { background: var(--bg-active); color: var(--text); }
  .seg button.allow { position: relative; background: color-mix(in srgb, var(--speaking) 30%, var(--bg-1)); border-color: var(--speaking); color: var(--text); }
  .seg button.deny { position: relative; background: color-mix(in srgb, var(--danger) 32%, var(--bg-1)); border-color: var(--danger); color: var(--text); }
  .dash { width: 8px; height: 1px; background: currentColor; }
  .look { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 22px; margin-top: 4px; }
  .lab { margin: 16px 0 6px; font-size: 13px; font-weight: 600; color: var(--text-dim); }
  .lab.first { margin-top: 16px; }
  .swatches, .icons { display: flex; flex-wrap: wrap; gap: 5px; }
  .swatch { width: 28px; height: 28px; border: 2px solid transparent; }
  .swatch.none { background: linear-gradient(135deg, transparent 47%, var(--danger) 47%, var(--danger) 53%, transparent 53%), var(--bg-0); border-color: var(--line-strong); }
  .swatch.on { border-color: var(--text); }
  .icons button { width: 36px; height: 36px; display: inline-flex; align-items: center; justify-content: center; background: var(--bg-0); border: 1px solid var(--line-strong); color: var(--text-dim); }
  .icons button:hover { background: var(--bg-hover); }
  .icons button.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .upload { margin-top: 8px; }
  .check { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; font-size: 14px; font-weight: 400; color: var(--text); }
  .people { margin-top: 10px; border: 1px solid var(--line); }
  .people li { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 40px; padding: 4px 10px; font-size: 14px; flex-wrap: wrap; }
  .people li + li { border-top: 1px solid var(--line); }
  .guest { justify-content: space-between; gap: 8px; min-height: 36px; padding: 0 8px; font-size: 14px; }
  .toggles { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 6px; margin-top: 10px; }
  .toggle { display: flex; align-items: center; gap: 8px; min-height: 40px; margin: 0; padding: 0 10px; background: var(--bg-2); border: 1px solid var(--line-strong); font-size: 14px; font-weight: 550; color: var(--text); }
  .toggle.on { border-color: var(--accent); }
  .toggle span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .registration { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--line); }
  .keys { display: flex; flex-direction: column; gap: 8px; max-width: 720px; }
  .key { display: flex; flex-direction: column; min-width: 0; }
  code { font-family: var(--mono); font-size: 13px; overflow-wrap: anywhere; }
  small { font-size: 12px; color: var(--text-dim); }
  .acts { display: inline-flex; gap: 4px; }
  .link { color: var(--link); font-size: 13px; }
  .link.danger { color: var(--danger); }
  .btn.danger { color: var(--danger); }
  .small { margin: 0; font-size: 12px; line-height: 1.4; color: var(--text-dim); }
  .only { margin: 8px 0 12px; }
  .seen { margin-bottom: 8px; font-variant-numeric: tabular-nums; }
  .dim { color: var(--text-dim); }
  .pad { padding: 8px 10px; }
  .warn { margin: 12px 0 0; font-size: 13px; color: var(--warn); }
  .foot { flex: 1; min-width: 0; margin: 0; font-size: 13px; }
  .err { color: var(--danger); }
</style>
