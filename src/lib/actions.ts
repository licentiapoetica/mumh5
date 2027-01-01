import { MAX_DISPLAY_NAME } from '../core/display-name.ts';
import { session, sessions, type Session } from './session.svelte.ts';
import { share } from './share.svelte.ts';
import { ui } from './ui.svelte.ts';
import { store } from './settings.svelte.ts';
import { t } from './i18n.svelte.ts';
import { voice, userKey } from './audio/voice.svelte.ts';
import { sounds } from './audio/sounds.svelte.ts';
import { menu, type MenuItem } from './menu.svelte.ts';
import { PERM, type Channel, type User } from '../core/client.ts';
import { POKE_MAX } from '../core/poke.ts';
import { stripMark } from '../core/text-signal.ts';
import { moderationAllowed, resetContentState } from '../core/moderation.ts';
import { roleSubmenu } from './quick-roles.svelte.ts';
import { makeAnimatedAvatar } from './images.ts';
import { tick } from 'svelte';

// Sets your picture from a file; returns what went wrong, if anything
export async function setPictureFromFile(file: Blob): Promise<string | null> {
  try {
    const limit = session.htmlLimit > 0 ? Math.min(session.htmlLimit, 131072) : 131072;
    const made = await makeAnimatedAvatar(file, limit);
    if (!made) return t('avatar.tooBig');
    await sessions.setAvatar(made.bytes);
    return made.still ? t('avatar.still') : null;
  } catch {
    return t('banner.unreadable');
  }
}

// Someone you cannot hear by your own choice: "Mute for me" or a volume of 0. Only this client knows.
export function mutedForMe(u: User): boolean {
  if (u.session === session.self?.session) return false;
  const key = userKey(u);
  return !!voice.settings.localMutes[key] || (voice.settings.userVolumes[key] ?? 1) <= 0;
}

// The icon for someone muted or deafened. Your own mute comes first, since it is the one you can
// undo, then deafened, since it includes muted
export function voiceMark(u: User): { icon: 'volume-off' | 'headphones-off' | 'mic-off'; admin: boolean; title: string } | null {
  const theirs = u.deaf || u.selfDeaf
    ? { icon: 'headphones-off' as const, admin: !!u.deaf, title: u.deaf ? t('user.deafenedByServer') : t('user.deafened') }
    : u.mute || u.selfMute || u.suppress
      ? { icon: 'mic-off' as const, admin: !!(u.mute || u.suppress), title: u.mute ? t('user.mutedByServer') : u.suppress ? t('user.suppressed') : t('user.muted') }
      : null;
  if (!mutedForMe(u)) return theirs;
  return { icon: 'volume-off', admin: false, title: [t('user.mutedForMe'), theirs?.title].filter(Boolean).join(', ') };
}

// A person's profile card, next to the element that was clicked (or at a point, from a menu)
export function openProfile(user: number, at: Element | { x: number; y: number }, from?: Element | null): void {
  // Stays lit while the card is open; from a menu, the row the menu belonged to
  const row = from ?? (at instanceof Element ? at.closest('[data-menu-row]') : null) ?? undefined;
  const r = at instanceof Element ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y };
  session.loadComment(user);
  ui.profile = { session: user, anchor: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, el: at instanceof Element ? at : undefined, row };
}

// Who added something to the media player. The media server only knows the account name, so
// someone who is offline has no card and shows with that name.
export function mediaAdder(by: string, source: Session = session): { user?: User; text: string } {
  const user = source.allUsers().find(u => u.name === by);
  if (user && user.session === source.self?.session) return { user, text: t('cm.addedByYou') };
  return { user, text: t('cm.addedBy', { name: user ? store.displayName(user) : by }) };
}

export function showServerCert(): void {
  const cert = session.serverCert;
  if (!cert?.chain.length) return;
  ui.cert = {
    title: t('channel.certOf', { name: session.server?.host ?? '' }), chain: cert.chain,
    status: cert.authorized
      ? { ok: true, text: t('serverCert.valid') }
      : { ok: false, text: t('serverCert.untrusted', { reason: cert.authError ?? t('serverCert.unknownReason') }) }
  };
}

// Whether a channel has a description to show (text channel and role marks alone are none).
// Long ones are announced by hash only, so a hash counts until the text arrives.
export function hasDescription(c: Channel): boolean {
  return !!(stripMark(c.description) || (!c.description && c.descriptionHash));
}

// Pins a channel's description popup next to its row, or unpins it when it already is
export function toggleDescription(id: number): void {
  ui.pinnedChannel = ui.pinnedChannel === id ? null : id;
  if (ui.pinnedChannel != null) session.loadDescription(id);
}

// Brings a channel's row into view: opens the channels around it, scrolls to it, selects and focuses it
export async function revealChannel(id: number): Promise<void> {
  for (let p = session.channel(id)?.parent; p != null; p = session.channel(p)?.parent) {
    if (!session.isExpanded(p)) session.expanded[p] = true;
  }
  if (!session.isText(id)) session.selectedChannel = id;
  await tick();
  const row = document.querySelector<HTMLElement>(`.row.channel[data-channel="${id}"]`);
  row?.scrollIntoView({ block: 'nearest' });
  row?.querySelector<HTMLElement>('.name')?.focus({ preventScroll: true });
}

// Bans are checked on root; greyed out only when the server said no
export function bansItem(): MenuItem {
  const no = session.can(0, PERM.Ban) === false;
  return { label: t('menu.bans'), disabled: no, title: no ? t('menu.bansNeedBan') : undefined, action: () => (ui.bans = true) };
}

// Right-click menu for a channel in the tree
export function channelMenu(c: Channel): MenuItem[] {
  const here = session.self?.channelId === c.id;
  const mine = session.self?.channelId ?? 0;
  // Greyed out only when the server said no; unknown permissions stay enabled
  const no = (bit: number) => session.can(c.id, bit) === false;
  const linked = c.links.has(mine);
  const manage: MenuItem[] = [
    { separator: true, label: '' },
    { label: t('menu.createChannel'), disabled: no(PERM.MakeChannel) && no(PERM.MakeTempChannel), action: () => (ui.channelDialog = { mode: 'create', parent: c.id }) },
    { label: t('menu.editChannel'), disabled: no(PERM.Write), action: () => (ui.channelDialog = { mode: 'edit', id: c.id }) },
    { label: t('menu.permissions'), disabled: no(PERM.Write), action: () => (ui.channelDialog = { mode: 'edit', id: c.id, tab: 'permissions' }) },
    // Only with a media server; it checks the right itself
    ...(session.media.available && !session.isText(c.id) && (session.media.channels[c.id]?.rights.manage || !no(PERM.Write))
      ? [{ label: t('cm.settings'), action: () => { ui.channelDialog = { mode: 'edit', id: c.id, tab: 'media' }; } }] : []),
    // Register opens its members part; Write includes it
    { label: t('menu.roles'), disabled: session.can(0, PERM.Register) !== true, action: () => (ui.rolesDialog = {}) },
    bansItem()
  ];
  // Links carry voice, so text channels have none. Linking needs Link on both channels; a link can be
  // removed from either side, so it goes through the one we may edit
  const voiceLinks = !session.isText(c.id) && !session.isText(mine);
  if (!here && voiceLinks) {
    if (linked) {
      const side = session.mayUnlink(c.id) !== false ? c.id : session.mayUnlink(mine) !== false ? mine : null;
      manage.push({ label: t('menu.unlinkMine'), disabled: side == null, title: side == null ? t('links.needsOne') : undefined,
        action: () => side != null && session.client?.setLinks(side, [], [side === c.id ? mine : c.id]) });
    } else {
      const may = session.mayLink(c.id, mine) !== false;
      manage.push({ label: t('menu.linkMine'), disabled: !may, title: may ? t('links.linkHint') : t('links.needsBoth'),
        action: () => session.client?.setLinks(c.id, [mine], []) });
    }
  }
  if (c.links.size) manage.push({ label: t('menu.unlinkAll'), disabled: no(PERM.LinkChannel), title: no(PERM.LinkChannel) ? t('links.needsThis') : undefined,
    action: () => session.client?.setLinks(c.id, [], [...c.links]) });
  if (c.id !== 0) {
    manage.push({
      label: t('menu.deleteChannel'), danger: true, disabled: no(PERM.Write),
      action: () => (ui.prompt = {
        title: t('common.deleteQuestion', { name: c.name }), label: '', confirm: t('menu.deleteChannelConfirm'), danger: true, input: 'none',
        text: t('menu.deleteChannelText'),
        onsubmit: () => { session.client?.removeChannel(c.id); sounds.play('channelDeleted'); }
      })
    });
  }
  // A text channel is opened, not joined; a voice channel is joined
  const open: MenuItem[] = [
    session.isText(c.id)
      ? { label: t('panel.openChat'), action: () => session.selectView(`ch:${c.id}`) }
      : { label: here ? t('menu.youAreHere') : c.canEnter ? t('panel.join') : t('menu.joinPassword'), action: () => session.joinChannel(c.id), disabled: here },
    ...(session.isText(c.id) || here ? [] : [{
      label: t('menu.sendToChannel'), disabled: no(PERM.TextMessage),
      action: () => (ui.channelMessage = { id: c.id, server: session.server?.id ?? '' })
    }]),
    ...(session.isText(c.id) ? [] : [{
      label: c.id === 0 ? t('menu.sendToAll') : t('menu.sendToTree'), disabled: no(PERM.TextMessage),
      title: no(PERM.TextMessage) ? t('menu.sendToTreeDenied') : undefined,
      action: () => (ui.treeMessage = { id: c.id, server: session.server?.id ?? '' })
    }]),
  ];
  return [
    { header: true, label: c.name || t('userBar.root') },
    ...open,
    ...(!session.isText(c.id) ? [{ label: t('menu.selectPeople'), disabled: session.movingUsers || !session.usersIn(c.id).length,
      action: () => session.selectChannelUsers(c.id) }] : []),
    ...(hasDescription(c) ? [{ label: t('tree.showDescription'), action: () => { ui.pinnedChannel = null; toggleDescription(c.id); } }] : []),
    { separator: true, label: '' },
    { label: session.isExpanded(c.id) ? t('tree.collapse') : t('tree.expand'), action: () => session.toggleExpanded(c.id), disabled: c.id === 0 },
    { label: t('menu.expandAll'), action: () => session.setAllExpanded(true) },
    { label: t('menu.collapseAll'), action: () => session.setAllExpanded(false) },
    { separator: true, label: '' },
    { label: t('menu.copyChannelName'), action: () => navigator.clipboard.writeText(c.name || t('userBar.root')) },
    ...manage
  ];
}

// Right-click menu for a user. Moderation entries are greyed out only when the server said no; it decides
// otherwise and answers with a permission denial when permissions are still unknown.
export function userMenu(u: User): MenuItem[] {
  const self = session.self;
  const isSelf = u.session === self?.session;
  const items: MenuItem[] = [
    { header: true, label: store.displayName(u) },
    isSelf
      ? { label: t('profile.edit'), action: () => { ui.profile = null; ui.profileEdit = true; } }
      : { label: t('menu.viewProfile'), action: () => openProfile(u.session, menu.last, menu.lastRow) },
    { label: session.selectedUsers.includes(u.session) ? t('menu.unselect') : t('menu.select'), disabled: session.movingUsers,
      action: () => session.toggleUser(u.session) }
  ];
  if (isSelf) {
    items.push(
      { label: t('userBar.mute'), checked: u.selfMute, action: () => session.setSelfMute(!u.selfMute) },
      { label: t('userBar.deafen'), checked: u.selfDeaf, action: () => session.setSelfDeaf(!u.selfDeaf) },
      { label: t('menu.changeName'), action: () => changeNamePrompt(u) }
    );
    if (u.userId == null) items.push({ label: t('menu.registerSelf'), action: () => registerPrompt(u) });
    items.push({ label: t('menu.useKey'), action: accessKeyPrompt });
  } else {
    const sharing = session.sharing[u.session];
    if (sharing === 'camera') {
      // Cameras show by themselves; this is the per-person switch
      const hidden = share.isHidden(sessions.active, u.session) || !share.watchOf(u.session, sessions.active);
      items.push({ label: hidden ? t('menu.showCamera') : t('menu.hideCamera'), action: () => share.hideCamera(sessions.active, u.session, !hidden) });
    } else if (sharing) items.push({ label: t('menu.watchScreen'), action: () => share.watch(sessions.active, u.session) });
    items.push(
      { label: t('profile.message'), action: () => session.selectView(`dm:${u.session}`) },
      { label: t('menu.poke'), action: () => pokePrompt(u) },
      { label: t('menu.muteForMe'), checked: !!voice.settings.localMutes[userKey(u)], action: () => voice.setLocalMute(u, !voice.settings.localMutes[userKey(u)]) },
      {
        label: t('menu.volume'),
        slider: {
          value: voice.settings.userVolumes[userKey(u)] ?? 1, min: 0, max: 3, step: 0.05,
          format: v => `${Math.round(v * 100)}%`,
          oninput: v => voice.setUserVolume(u, v)
        }
      },
      { label: t('menu.nickname'), action: () => nicknamePrompt(u) }
    );
    if (self && u.channelId !== self.channelId) {
      items.push({ label: t('menu.moveToMine'), action: () => session.moveUser(u.session, self.channelId) });
    }
  }
  // Greyed out only when the server said no; unknown permissions stay enabled
  const allowed = moderationAllowed((c, b) => session.can(c, b), u, isSelf);
  const denied = (ok: boolean) => ok ? undefined : t('menu.noPermission');
  items.push(
    { separator: true, label: '' },
    { label: t('menu.serverMute'), checked: u.mute, disabled: !allowed.mute, title: denied(allowed.mute), action: () => session.setServerMute(u.session, !u.mute) },
    { label: t('menu.serverDeafen'), checked: u.deaf, disabled: !allowed.deafen, title: denied(allowed.deafen), action: () => session.setServerDeaf(u.session, !u.deaf) },
    { label: t('profile.priority'), checked: u.prioritySpeaker, disabled: !allowed.priority, title: denied(allowed.priority), action: () => session.setPrioritySpeaker(u.session, !u.prioritySpeaker) }
  );
  if (u.suppress) items.push({ label: t('menu.liftSuppression'), disabled: !allowed.liftSuppress, title: denied(allowed.liftSuppress) ?? t('menu.liftSuppressionHelp'), action: () => session.liftSuppress(u.session) });
  if (!isSelf && resetContentState(u)) {
    items.push({
      label: t('menu.removeContent'), danger: true, disabled: !allowed.resetContent, title: denied(allowed.resetContent),
      action: () => (ui.prompt = {
        title: t('menu.removeContentTitle', { name: withAccount(u) }), label: '', confirm: t('menu.removeContentConfirm'), danger: true, input: 'none',
        text: t('menu.removeContentText'),
        onsubmit: () => session.resetContent(u.session)
      })
    });
  }
  if (!isSelf && u.userId == null) items.push({ label: t('menu.registerUser'), disabled: !allowed.register, title: denied(allowed.register), action: () => registerPrompt(u) });
  if (u.userId == null) items.push({ label: t('roles.roles'), disabled: true, title: t('menu.rolesRegisteredOnly') });
  else if (u.userId !== 0) {
    const userId = u.userId;
    items.push(session.can(0, PERM.Write) !== false
      ? { label: t('roles.roles'), submenu: roleSubmenu(userId) }
      : session.can(0, PERM.Register)
        ? { label: t('menu.roles'), action: () => (ui.rolesDialog = { tab: 'members', userId }) }
        : { label: t('roles.roles'), disabled: true, title: t('menu.rolesNeedWrite') });
  }
  if (!isSelf) {
    items.push(
      { separator: true, label: '' },
      { label: t('menu.kick'), danger: true, disabled: !allowed.kick, title: denied(allowed.kick), action: () => (ui.prompt = { title: t('menu.kickTitle', { name: withAccount(u) }), label: t('menu.reason'), confirm: t('perm.kick'), danger: true, onsubmit: r => session.kick(u.session, r) }) },
      { label: t('menu.ban'), danger: true, disabled: !allowed.ban, title: denied(allowed.ban), action: () => (ui.prompt = { title: t('menu.banTitle', { name: withAccount(u) }), label: t('menu.reason'), confirm: t('perm.ban'), danger: true, onsubmit: r => session.kick(u.session, r, true) }) }
    );
  }
  items.push({ separator: true, label: '' }, { label: t('menu.copyName'), action: () => navigator.clipboard.writeText(store.displayName(u)) });
  if (u.hash) items.push({ label: t('menu.copyHash'), action: () => navigator.clipboard.writeText(u.hash) });
  items.push({ separator: true, label: '' }, { label: t('menu.information'), action: () => (ui.userInfo = u.session) });
  return items;
}

// A key from a server admin; kept like a channel password and sent on every connect
function accessKeyPrompt(): void {
  ui.prompt = {
    title: t('key.title'), label: t('audience.key'), confirm: t('key.use'),
    onsubmit: key => { if (key.trim()) session.rememberChannelPassword(key.trim()); }
  };
}

// For decisions about a person: the account name cannot be chosen freely
function withAccount(u: User): string {
  const shown = store.displayName(u);
  return shown === u.name || shown.endsWith(`(${u.name})`) ? shown : `${shown} (${u.name})`;
}

// Registering fixes the account name, so it always asks. done: runs once it was sent
export function registerPrompt(u: User, done?: () => void): void {
  const client = session.client, person = client?.users.get(u.session);
  if (!client || !person) return;
  const own = u.session === client.session;
  ui.prompt = {
    title: own ? t('register.selfTitle') : t('register.title', { name: withAccount(u) }), label: '', confirm: t('common.register'), input: 'none',
    text: own ? t('register.selfText', { name: u.name }) : t('register.text', { name: u.name }),
    onsubmit: () => {
      // The server shown may have changed meanwhile, or the session number gone to someone else
      if (session.client !== client || client.users.get(u.session) !== person || person.userId != null) return;
      session.register(u.session);
      done?.();
    }
  };
}

export function changeNamePrompt(u: User): void {
  if (!session.canChooseName) {
    ui.prompt = {
      title: t('name.title'), label: '', confirm: t('common.close'), input: 'none',
      text: t('name.notAllowed'),
      onsubmit: () => {}
    };
    return;
  }
  ui.prompt = {
    title: t('name.title'), label: t('name.display'), confirm: t('common.save'), initial: u.chosenName || u.name, maxlength: MAX_DISPLAY_NAME,
    text: t('name.help', { name: u.name }),
    onsubmit: name => session.setDisplayName(name)
  };
}

export function pokePrompt(u: User): void {
  ui.prompt = {
    title: t('poke.title', { name: store.displayName(u) }), label: t('poke.message'), confirm: t('poke.confirm'), maxlength: POKE_MAX,
    text: t('poke.help'),
    onsubmit: note => session.poke(u.session, note)
  };
}

export function nicknamePrompt(u: User): void {
  ui.prompt = {
    title: t('nickname.title', { name: withAccount(u) }), label: t('nickname.label'), confirm: t('common.save'),
    initial: store.nicknames[userKey(u)] ?? '',
    onsubmit: nick => store.setNickname(userKey(u), nick)
  };
}

