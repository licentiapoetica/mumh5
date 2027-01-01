import { createCodec } from '../core/proto.ts';
import { removeSeveral, type RegisteredUser, type Registration, type RemovalResult } from '../core/registered.ts';
import { denialText } from './error-text.ts';
import { MumbleClient, PERM, type Channel, type ChannelAcl, type User, type TextMessage } from '../core/client.ts';
import { native, desktop, openTransport, relayTransport } from './native.ts';
import { MumpeerSession } from './mumpeer.svelte.ts';
import { MediaSession } from './media-server.svelte.ts';
import { isMediaTicket } from '../core/media-signal.ts';
import { share, type ShareKind } from './share.svelte.ts';
import { textChannels } from './text-channels.ts';
import { chatHistory, type SavedMessage } from './chat-history.ts';
import { currentChatMessage, historyHours } from '../core/chat-retention.ts';
import { chatAuthorKey, chatAuthorKeys } from '../core/chat-author.ts';
import { MAX_HTML, type TextMsg } from '../core/text-signal.ts';
import { resetContentState } from '../core/moderation.ts';
import { parseAdmins, rootAdmins, withAdmins } from '../core/admins.ts';
import { docFromRoles, isBuiltinRole, parseRoles, prepareRoles, refreshDoc, roleMembers, rolesFromAcl, rolesOf, roleTint, setMember, withRoles, type RoleDoc, type RoleInfo } from '../core/roles.ts';
import { effectivePermissions } from '../core/access.ts';
import { withPassword } from '../core/channel-password.ts';
import { linkedGroup, linkState, mayLink, mayUnlink, type LinkState } from '../core/channel-links.ts';
import { cleanDisplayName, withDisplayName } from '../core/display-name.ts';
import { bannerMark, withBanner, type Banner } from '../core/banner.ts';
import type { ServerCertInfo } from '../core/transport.ts';
import { store, type SavedServer } from './settings.svelte.ts';
import { renderIncoming, textToHtml, formatBytes, type Embed } from './html.ts';
import { escapeHtml } from '../core/html.ts';
import { makeInlineImage, originalImage, videoPoster } from './images.ts';
import { ownAvatar } from './avatar.svelte.ts';
import { ownBanner, type BannerSource } from './banner.svelte.ts';
import { files, fileKind } from './files.svelte.ts';
import { announce, isPiece } from '../core/file-transfer.ts';
import { encodePoke, decodePoke } from '../core/poke.ts';
import { copyReactions, messageRef, textRef, type Reaction } from '../core/reactions.ts';
import { reactions } from './reactions.ts';
import { ui } from './ui.svelte.ts';
import { notifyPoke } from './notify.ts';
import { voice } from './audio/voice.svelte.ts';
import { connLog } from './conn-log.svelte.ts';
import { sounds } from './audio/sounds.svelte.ts';
import { planUserMove, movePending, confirmUserMove, failUserMove, remainingSelection, type UserMove } from '../core/user-move.ts';
import { t } from './i18n.svelte.ts';

const codec = createCodec();
const commentTag = (session: number, hash: Uint8Array) => `c:${session}:${[...hash].join(',')}`;
const pictureTag = (session: number, hash: Uint8Array) => `t:${session}:${[...hash].join(',')}`;
const COMMENT_BATCH = 20;
const COMMENT_PAUSE_MS = 500;
// How long a "connected" line may still change to the person's chosen name
const JOIN_NAME_WAIT_MS = 5000;
const NAMES_WAIT_MS = 2000;
const descriptionTag = (id: number, hash: Uint8Array) => `d:${id}:${[...hash].join(',')}`;

// Murmur names a picture by the SHA-1 of its bytes. false where it cannot be computed (no
// crypto.subtle outside a secure context), so the picture is sent as before.
async function isDigest(hash: Uint8Array | null | undefined, bytes: Uint8Array): Promise<boolean> {
  if (!hash || !globalThis.crypto?.subtle) return false;
  try {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes as BufferSource));
    return digest.length === hash.length && digest.every((v, i) => v === hash[i]);
  } catch {
    return false;
  }
}

// A chat view is a channel ("ch:<id>") or a direct conversation with a user ("dm:<session>").
export type ViewKey = `ch:${number}` | `dm:${number}`;

// Takes the reason why something was not sent; false when it cannot show it any more
export type OnProblem = (text: string) => boolean;

// Where a message to a channel and its subchannels went. The name as it was then; all: the whole server
export interface SentTree { all: boolean; name: string }

export interface ChatEntry {
  id: number;
  kind: 'text' | 'system';
  author: string;
  authorSession: number | null;
  authorIdentity?: string;
  self: boolean;
  html: string;
  embeds: Embed[];
  time: number;
  // Names the message for reactions (see core/reactions.ts); unset where it cannot have any
  ref?: string;
  reactions: Reaction[];
  historyId?: string;
  tree?: SentTree;
}

// A file being read before it is announced
export interface FileJob {
  id: number;
  key: string;
  name: string;
  progress: number;
}

export interface CertPrompt {
  server: SavedServer;
  hostPort: string;
  fingerprint: string;
  previous: string;
}

let nextId = 1;

/** What certificates and access tokens are kept under. */
export const hostKey = (s: { host: string; port: number }): string => `${s.host.toLowerCase()}:${s.port}`;

export class Session {
  readonly mumpeer = new MumpeerSession(this);
  readonly media = new MediaSession(this);
  status = $state<'idle' | 'connecting' | 'connected'>('idle');
  error = $state('');
  server = $state<SavedServer | null>(null);
  // Bumped on every client state change; views read it to re-derive from the client's maps
  tick = $state(0);
  view = $state<ViewKey>('ch:0');
  logs = $state<Record<string, ChatEntry[]>>({});
  unread = $state<Record<string, number>>({});
  // Text channels opened as chat tabs; kept across a reconnect. A voice channel's chat is only the one you are in:
  // Murmur delivers channel messages to the people in the channel, so there is nothing to read from outside.
  openTexts = $state<number[]>([]);
  dmNames = $state<Record<string, string>>({});
  preparing = $state<FileJob[]>([]);
  certPrompt = $state<CertPrompt | null>(null);
  rtt = $state(0);
  // Who in our channel is sharing their screen, by session (mumh5 clients only)
  sharing = $state<Record<number, ShareKind>>({});
  // Why the last connection ended, shown with a Reconnect button (null after a normal disconnect)
  disconnectInfo = $state<{ kind: 'kicked' | 'banned' | 'lost' | 'rejected'; by: string; reason: string } | null>(null);
  // Seconds until the next automatic reconnect, counting down; null when none is waiting
  reconnectDelay = $state<number | null>(null);
  private reconnectTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  // When the current connection logged in; only one that stayed up a while resets the backoff
  private syncedAt = 0;
  // This connection ended in a way retrying cannot fix: a ban, or a refused login
  private noRetry = false;
  // Our channel when the connection dropped, joined again after an automatic reconnect
  private lostChannel: number | null = null;
  // The server refused the login over a password; App.svelte asks for one while this server is shown.
  // account: refused for the account name, which may belong to someone else's certificate
  passwordNeeded = $state.raw<{ account: boolean; wrong: boolean } | null>(null);
  private loginPrompt: typeof ui.prompt = null;
  // A login password that was entered but not accepted yet; saved in the entry once it is
  private loginTry: string | null = null;
  private removedBy: { kind: 'kicked' | 'banned'; by: string; reason: string } | null = null;
  // Last known channel per user, to tell joins from leaves of our channel for sounds
  private lastChannel = new Map<number, number>();
  // TLS details of the current server, for the certificate viewer and the trusted badge
  serverCert = $state<ServerCertInfo | null>(null);
  // Channel tree expansion the user chose; channels not in here follow the default
  expanded = $state<Record<number, boolean>>({});
  selectedUsers = $state<number[]>([]);
  selectingUsers = $state(false);
  userMove = $state<UserMove | null>(null);
  private userMoveTimer: ReturnType<typeof setTimeout> | undefined;
  get movingUsers(): boolean { return movePending(this.userMove); }
  // Channel highlighted by a single click in the tree (a double click joins)
  selectedChannel = $state<number | null>(null);

  client: MumbleClient | null = null;
  // Rebuild once per client update, rather than searching every user for every message.
  private chatAuthors = $derived.by(() => {
    void this.tick;
    return new Map([...(this.client?.users.values() ?? [])].flatMap(u => chatAuthorKeys(u).map(k => [k, u.session] as const)));
  });
  // Incremented per connect so a slow, superseded attempt can tell it is stale
  private attempt = 0;
  // Blob hashes already requested, so a preview does not ask the server repeatedly
  private requested = new Set<string>();
  // Your chosen name waits for your own long description, which must not be overwritten
  private nameTask: { set: string } | 'restore' | 'persist' | 'banner' | null = null;
  // A new name on its way to the server, undone if the server refuses the longer comment
  private nameWrite: { key: string; before: string; at: number } | null = null;
  // A comment with your banner picture on its way; if refused, it goes again without the picture
  private bannerWrite: { base: string; name: string; at: number } | null = null;
  private bannerColorOnly = false;
  private namesStarted = false;
  // Long comments to fetch for the names inside them, asked for a few at a time
  private wantedComments = new Set<number>();
  private commentTimer: ReturnType<typeof setTimeout> | null = null;
  // "connected" lines that still show the account name: the chosen name arrives in the person's
  // comment after the server first announces them, and then rewrites the line
  private joinNotes = new Map<number, { key: string; id: number; timer: ReturnType<typeof setTimeout> }>();
  // Pictures of people here as object URLs, made the first time each one is shown
  private pictures = new Map<number, { bytes: Uint8Array; url: string }>();
  // Pictures to fetch, collected while a list renders and asked for in one request
  private wantedPictures = new Set<number>();
  // Last file announcement with a preview picture, resent without it if the server refuses it
  private lastImageSend: { key: string; fallback: string; at: number } | null = null;
  // Channel we asked to move to; the chat view switches when the server confirms it
  private pendingJoin: number | null = null;
  // A password being tried on a locked channel; saved once the server lets us in
  private passwordTry: { id: number; password: string } | null = null;
  // Admins according to the root ACL, until the description they are published in has loaded
  private adminList: number[] | null = null;
  // The root rules behind adminList, to bring the published role members up to date
  private rootAcl: ChannelAcl | null = null;
  // Our own new role data is on its way: nothing may rewrite the description from the old text
  private rolesSending = false;
  private rolesTimer: ReturnType<typeof setTimeout> | undefined;
  private roleCache: { text: string; doc: RoleDoc | null } = { text: '', doc: null };
  // The root rules were saved, so the published admin list may be out of date
  private adminsStale = false;
  // Mute and deafen the app set by itself (your choice from before connecting, or restored when
  // voice comes back here); the server's confirmation of exactly that plays no sound
  private applied: { mute: boolean; deaf: boolean } | null = null;
  // Your mute and deafen as last seen, so sounds follow real changes: the server repeats fields that
  // did not change (unmuting also sends "not deafened")
  private own: { mute: boolean; deaf: boolean } | null = null;

  // ─── Derived helpers ────────────────────────────────────────────────────────
  // The client mutates its objects in place. These return shallow copies and read `tick`,
  // so every state change hands Svelte new objects and dependent views update.

  get self(): User | null {
    void this.tick;
    const u = this.client?.self;
    return u ? { ...u } : null;
  }

  channel(id: number): Channel | undefined {
    void this.tick;
    const c = this.client?.channels.get(id);
    return c && { ...c };
  }

  user(session: number): User | undefined {
    void this.tick;
    const u = this.client?.users.get(session);
    return u && { ...u };
  }

  chatAuthor(entry: ChatEntry): User | undefined {
    const id = entry.self ? this.self?.session : entry.authorIdentity ? this.chatAuthors.get(entry.authorIdentity) : undefined;
    return id != null ? this.user(id) : undefined;
  }

  childrenOf(parent: number | null): Channel[] {
    void this.tick;
    if (!this.client) return [];
    return [...this.client.channels.values()]
      .filter(c => (parent === null ? c.id === 0 : c.parent === parent && c.id !== 0))
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
      .map(c => ({ ...c }));
  }

  usersIn(channelId: number): User[] {
    void this.tick;
    if (!this.client) return [];
    return [...this.client.users.values()]
      .filter(u => u.channelId === channelId)
      .sort((a, b) => store.displayName(a).localeCompare(store.displayName(b)))
      .map(u => ({ ...u }));
  }

  // People who listen to a channel from another one. They are not in it, so nothing counts them.
  listenersOf(channelId: number): User[] {
    void this.tick;
    if (!this.client) return [];
    return [...this.client.users.values()]
      .filter(u => u.listening.has(channelId) && u.channelId !== channelId)
      .sort((a, b) => store.displayName(a).localeCompare(store.displayName(b)))
      .map(u => ({ ...u }));
  }

  allUsers(): User[] {
    void this.tick;
    return this.client ? [...this.client.users.values()].sort((a, b) => store.displayName(a).localeCompare(store.displayName(b))).map(u => ({ ...u })) : [];
  }

  beginUserSelection(): void {
    if (this.movingUsers) return;
    this.userMove = null;
    this.selectingUsers = true;
    ui.profile = null;
  }

  // Every entry point uses the same mode, including modifier-click and person menus.
  toggleUser(id: number): void {
    if (this.movingUsers) return;
    this.beginUserSelection();
    this.selectedUsers = this.selectedUsers.includes(id) ? this.selectedUsers.filter(s => s !== id) : [...this.selectedUsers, id];
  }

  clearUserSelection(): void {
    if (this.movingUsers) return;
    if (this.selectedUsers.length) this.selectedUsers = [];
    this.selectingUsers = false;
    this.userMove = null;
  }

  selectChannelUsers(channelId: number): void {
    if (this.movingUsers) return;
    this.beginUserSelection();
    this.selectedUsers = [...new Set([...this.selectedUsers, ...this.usersIn(channelId).map(u => u.session)])];
  }

  private updateUserMove(): void {
    if (!this.userMove) return;
    this.selectedUsers = remainingSelection(this.userMove, this.selectedUsers);
    if (!this.movingUsers) {
      clearTimeout(this.userMoveTimer);
      if (!this.selectedUsers.length) this.selectingUsers = false;
      // The bar shows a finished move only when someone was not moved
      if (!this.userMove.people.some(p => p.status === 'failed')) this.userMove = null;
    }
  }

  private resetUserMove(): void {
    clearTimeout(this.userMoveTimer);
    this.userMove = null;
  }

  private timeUserMove(): void {
    clearTimeout(this.userMoveTimer);
    const batch = this.userMove;
    if (!batch || !this.movingUsers) return;
    this.userMoveTimer = setTimeout(() => {
      if (this.userMove !== batch) return;
      // Waiting for a password is a user decision, not a network timeout.
      for (const person of batch.people) {
        if (person.status === 'pending') failUserMove(batch, t('move.unconfirmed'), person.id);
      }
      this.updateUserMove();
    }, 15000);
  }

  moveUsers(ids: number[], channelId: number): void {
    const channel = this.channel(channelId);
    if (!this.client || !channel || this.isText(channelId) || this.movingUsers) return;
    const people = [...new Set(ids)].flatMap(id => {
      const u = this.user(id);
      return u ? [{ id, name: store.displayName(u), channelId: u.channelId }] : [];
    });
    if (!people.length) return;
    this.userMove = planUserMove(people, channelId, channel.name || 'Root', this.self?.session,
      id => this.can(id, PERM.Move));
    this.timeUserMove();
    for (const person of this.userMove.people) {
      if (person.status !== 'pending') continue;
      if (person.id === this.self?.session) this.joinChannel(channelId);
      else this.moveUser(person.id, channelId);
    }
    this.updateUserMove();
  }

  // Users in a channel and all of its subchannels
  subtreeUserCount(id: number): number {
    void this.tick;
    const client = this.client;
    if (!client) return 0;
    const ids = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of client.channels.values()) {
        if (c.parent != null && ids.has(c.parent) && !ids.has(c.id)) { ids.add(c.id); grew = true; }
      }
    }
    let n = 0;
    for (const u of client.users.values()) if (ids.has(u.channelId)) n++;
    return n;
  }

  // Channels with someone to show, in them or listening, there or further down
  private occupied(): Set<number> {
    void this.tick;
    const found = new Set<number>();
    const channels = this.client?.channels;
    for (const u of this.client?.users.values() ?? []) {
      for (const at of [u.channelId, ...u.listening]) {
        let id: number | null | undefined = at;
        while (id != null && !found.has(id)) {
          found.add(id);
          id = channels?.get(id)?.parent;
        }
      }
    }
    return found;
  }

  // Collapsed by default; channels with people in them open up, like the desktop client
  isExpanded(id: number): boolean {
    if (id === 0) return true;
    return this.expanded[id] ?? this.occupied().has(id);
  }

  toggleExpanded(id: number): void {
    this.expanded[id] = !this.isExpanded(id);
  }

  // Empty channels keep the default when collapsing, so they still open once someone joins
  setAllExpanded(open: boolean): void {
    const all: Record<number, boolean> = {};
    const occupied = this.occupied();
    for (const id of this.client?.channels.keys() ?? []) {
      if (open) all[id] = true;
      else if (id !== 0 && occupied.has(id)) all[id] = false;
    }
    this.expanded = all;
  }

  // Whether every channel that has something to show is open (root always is)
  get allExpanded(): boolean {
    void this.tick;
    const client = this.client;
    if (!client) return false;
    const occupied = this.occupied();
    const collapsible = new Set(occupied);
    for (const c of client.channels.values()) if (c.parent != null) collapsible.add(c.parent);
    collapsible.delete(0);
    return [...collapsible].every(id => this.expanded[id] ?? occupied.has(id));
  }

  // What the server told us about itself, for the server information dialog
  get serverInfo() {
    void this.tick;
    const c = this.client;
    if (!c) return null;
    return { version: c.serverVersion, maxBandwidth: c.maxBandwidth, config: { ...c.config }, users: c.users.size, channels: c.channels.size };
  }

  // How voice travels right now
  get voiceTransport(): { udp: boolean; rtt: number } {
    void this.tick;
    const c = this.client;
    // The setting (reactive) rather than the client's copy, so toggling it updates the view
    return { udp: !!c && c.udpOk && !voice.settings.forceTcp, rtt: c?.udpRtt ?? 0 };
  }

  // true / false when known, null when the server has not told us yet
  can(channelId: number, bit: number): boolean | null {
    void this.tick;
    return this.client?.can(channelId, bit) ?? null;
  }

  // Channel links (see core/channel-links.ts)
  linkState(channelId: number): LinkState {
    void this.tick;
    const c = this.client;
    if (!c) return { kind: 'none' };
    return linkState(c.channels, (id, bit) => c.can(id, bit), channelId, c.self?.channelId ?? null);
  }

  // Every channel the speech of this one reaches through links, directly or not
  linkedGroup(channelId: number): number[] {
    void this.tick;
    return this.client ? [...linkedGroup(this.client.channels, channelId)] : [];
  }

  channelIds(): number[] {
    void this.tick;
    return this.client ? [...this.client.channels.keys()] : [];
  }

  mayLink(from: number, to: number): boolean | null {
    void this.tick;
    const c = this.client;
    return c ? mayLink((id, bit) => c.can(id, bit), from, to) : null;
  }

  mayUnlink(from: number): boolean | null {
    void this.tick;
    const c = this.client;
    return c ? mayUnlink((id, bit) => c.can(id, bit), from) : null;
  }

  // Whether a channel lies somewhere below another (a channel cannot move into its own subtree)
  // A channel that is read and written without joining it (mumh5 clients only)
  isText(channelId: number): boolean {
    void this.tick;
    return textChannels.isText(this, channelId);
  }

  // SuperUser, or listed on the root channel by someone allowed to edit it (see core/admins.ts)
  isAdmin(user: { userId: number | null }): boolean {
    void this.tick;
    if (user.userId == null) return false;
    return user.userId === 0 || parseAdmins(this.client?.channels.get(0)?.description ?? '').includes(user.userId);
  }

  get roleDoc(): RoleDoc | null {
    void this.tick;
    const text = this.client?.channels.get(0)?.description ?? '';
    if (text !== this.roleCache.text) this.roleCache = { text, doc: parseRoles(text) };
    return this.roleCache.doc;
  }

  // Highest role first
  rolesFor(user: { userId: number | null }): RoleInfo[] {
    return rolesOf(this.roleDoc, user.userId);
  }

  roleColor(user: { userId: number | null }): string | undefined {
    if (store.settings.roleColors === false) return undefined;
    return roleTint(this.rolesFor(user).find(r => r.c)?.c ?? '');
  }

  roleName(group: string): string | undefined {
    return this.roleDoc?.roles.find(r => r.g === group)?.n;
  }

  isInside(channelId: number, ancestor: number): boolean {
    let c = this.client?.channels.get(channelId);
    while (c && c.parent != null) {
      if (c.parent === ancestor) return true;
      c = this.client?.channels.get(c.parent);
    }
    return false;
  }

  viewTitle(key: string = this.view): string {
    const [kind, id] = key.split(':');
    const channel = () => this.channel(Number(id))?.name || t('userBar.root');
    if (kind === 'ch') return channel();
    if (kind === 'tree') return Number(id) === 0 ? t('tree.everyone') : t('tree.withSubchannels', { name: channel() });
    const user = this.user(Number(id));
    return user ? store.displayName(user) : this.dmNames[key] ?? t('chat.offlineUser');
  }

  // ─── Connection ─────────────────────────────────────────────────────────────

  // automatic: a retry after the connection dropped. It keeps the chat, the channel tree and the
  // notice of why the connection ended, and voice stays reserved for this server.
  async connect(server: SavedServer, automatic = false): Promise<void> {
    const retries = automatic ? this.reconnectAttempts : 0;
    this.disconnect(automatic);
    this.reconnectAttempts = retries;
    const attempt = ++this.attempt;
    if (this.loginTry !== null) server = { ...server, password: this.loginTry };
    this.server = server;
    this.error = '';
    if (automatic) {
      // Sessions are numbered anew on every login: direct chats would reach someone else
      for (const k of Object.keys(this.logs)) if (k.startsWith('dm:')) delete this.logs[k];
      for (const k of Object.keys(this.unread)) if (k.startsWith('dm:')) delete this.unread[k];
    } else {
      this.logs = {};
      this.unread = {};
      this.openTexts = [];
      this.expanded = {};
      this.disconnectInfo = null;
      this.lostChannel = null;
    }
    this.selectedChannel = null;
    this.requested.clear();
    this.nameTask = null;
    this.nameWrite = null;
    this.bannerWrite = null;
    this.bannerColorOnly = false;
    this.namesStarted = false;
    this.wantedComments.clear();
    if (this.commentTimer) clearTimeout(this.commentTimer);
    this.commentTimer = null;
    for (const n of this.joinNotes.values()) clearTimeout(n.timer);
    this.joinNotes.clear();
    this.dropPictures();
    this.applied = null;
    this.own = null;
    this.passwordTry = null;
    this.adminList = null;
    this.adminsStale = false;
    this.serverCert = null;
    this.removedBy = null;
    this.noRetry = false;
    this.syncedAt = 0;
    this.status = 'connecting';

    if (!native) {
      this.fail(t('connect.needsApp'), false);
      return;
    }

    let transport;
    let info;
    try {
      transport = (await openTransport(server.host, server.port, server.identityId))!;
      // Superseded while the identity was being prepared
      if (attempt !== this.attempt) return transport.close();
      info = await transport.secure;
    } catch (e) {
      transport?.close();
      if (attempt === this.attempt) this.fail((e as Error).message);
      return;
    }
    if (attempt !== this.attempt) return transport.close();
    this.serverCert = info;

    // Trust on first use: pin the certificate, and stop before sending credentials if it changed
    const hostPort = hostKey(server);
    const pinned = store.pins[hostPort];
    if (!pinned) {
      store.pin(hostPort, info.fingerprint);
    } else if (pinned !== info.fingerprint && !info.authorized) {
      transport.close();
      this.certPrompt = { server, hostPort, fingerprint: info.fingerprint, previous: pinned };
      this.fail(t('connect.certChanged'), false);
      return;
    }

    const client = new MumbleClient(codec);
    client.forceTcp = voice.settings.forceTcp;
    this.client = client;
    this.mumpeer.attach(relayTransport(transport));
    this.media.attach(relayTransport(transport));
    this.wire(client);
    // TLS is up but the server may still never finish the login
    setTimeout(() => { if (this.client === client && !client.synced) client.disconnect('Login timed out'); }, 20000);
    try {
      const platform = await native.platformInfo();
      if (attempt !== this.attempt) return transport.close();
      client.connect(transport, {
        username: server.username,
        password: server.password,
        tokens: store.tokensFor(hostPort),
        os: platform.os,
        osVersion: platform.osVersion
      });
    } catch (e) {
      transport.close();
      if (attempt === this.attempt) client.disconnect((e as Error).message);
    }
  }

  reconnect(): void {
    const server = this.savedServer();
    if (server) this.connect(server);
  }

  // The entry as it is saved now: it may have been edited since this connection was made
  private savedServer(): SavedServer | null {
    const id = this.server?.id;
    return $state.snapshot(store.servers.find(s => s.id === id) ?? this.server) as SavedServer | null;
  }

  // The entry was edited without connecting again. A live connection keeps the address and account
  // it was made with; those come with the next one.
  serverSaved(s: SavedServer): void {
    if (!this.server) return;
    this.server.label = s.label;
    this.server.autoReconnect = s.autoReconnect;
    // The password in the entry may be a new one, or the address another
    this.loginTry = null;
    this.dropLoginPrompt();
    if (s.autoReconnect === false && this.reconnectTimer !== null) this.cancelReconnect();
  }

  acceptCertificate(): void {
    const p = this.certPrompt;
    if (!p) return;
    store.pin(p.hostPort, p.fingerprint);
    this.certPrompt = null;
    this.connect(p.server);
  }

  // Asks for the password the server wants and connects again with the one entered
  askLoginPassword(): void {
    const need = this.passwordNeeded;
    if (!need || !this.server) return;
    const { label, username } = this.server;
    ui.prompt = {
      title: t('login.title', { name: label }), label: t('common.password'), confirm: t('home.connect'), input: 'password', required: true,
      text: need.account
        ? need.wrong ? t('login.accountWrong', { name: username }) : t('login.accountNeeded', { name: username })
        : need.wrong ? t('login.wrong') : t('login.needed'),
      onsubmit: password => {
        if (!password || this.passwordNeeded !== need) return;
        this.loginTry = password;
        this.reconnect();
      },
      // Also runs after a submit, when a new attempt is already on its way
      oncancel: () => { if (this.passwordNeeded === need) this.passwordNeeded = null; }
    };
    // As the store holds it, to recognize it later
    this.loginPrompt = ui.prompt;
  }

  private dropLoginPrompt(): void {
    this.passwordNeeded = null;
    if (this.loginPrompt && ui.prompt === this.loginPrompt) ui.prompt = null;
    this.loginPrompt = null;
  }

  // keepVoice: an automatic reconnect follows, so voice is not handed to another server
  disconnect(keepVoice = false): void {
    this.resetUserMove();
    this.clearUserSelection();
    this.clearRetry();
    this.reconnectAttempts = 0;
    this.certPrompt = null;
    this.dropLoginPrompt();
    this.attempt++;
    const client = this.client;
    this.client = null;
    client?.disconnect();
    chatHistory.closed(this);
    share.closed(this);
    this.mumpeer.close();
    this.media.close();
    textChannels.closed(this);
    files.closed(this);
    reactions.closed(this);
    this.dropPictures();
    this.sharing = {};
    sessions.onClosed(this, keepVoice);
    this.status = 'idle';
    this.tick++;
  }

  // The page came back or the network returned: check a live connection, retry a waiting one now
  nudge(): void {
    if (this.client?.synced) { connLog.add(`${this.server?.label ?? 'server'}: checking the connection`); this.client.probe(); }
    else if (this.reconnectTimer !== null && this.server) {
      connLog.add(`${this.server.label}: retrying now`);
      this.clearRetry();
      void this.connect(this.savedServer()!, true);
    }
  }

  // The user stops waiting for the next automatic reconnect
  cancelReconnect(): void {
    this.clearRetry();
    this.reconnectAttempts = 0;
    if (!this.client) sessions.onClosed(this);
  }

  private clearRetry(): void {
    if (this.reconnectTimer !== null) clearInterval(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectDelay = null;
  }

  // Returns whether a retry is now waiting
  private scheduleReconnect(): boolean {
    if (!this.server || this.server.autoReconnect === false) return false;
    if (this.reconnectTimer !== null) return true;
    // A login that held for a minute was a working connection: start the backoff over. One that is
    // dropped right after login (a kick on join) keeps backing off, so Murmur's autoban never trips.
    if (this.syncedAt && Date.now() - this.syncedAt > 60_000) this.reconnectAttempts = 0;
    this.reconnectDelay = Math.min(5 * 2 ** Math.min(this.reconnectAttempts++, 3), 30);
    this.reconnectTimer = setInterval(() => {
      this.reconnectDelay = (this.reconnectDelay ?? 1) - 1;
      if (this.reconnectDelay > 0) return;
      this.clearRetry();
      void this.connect(this.savedServer()!, true);
    }, 1000);
    return true;
  }

  private fail(msg: string, retry = true): void {
    this.status = 'idle';
    this.error = msg;
    // Voice waited for this server through an automatic attempt; without another one it moves on
    if (!retry || !this.scheduleReconnect()) sessions.onClosed(this);
  }

  private wire(client: MumbleClient): void {
    const live = () => this.client === client;
    const bump = () => { if (live()) this.tick++; };

    client.on('synced', () => {
      if (!live()) return;
      this.status = 'connected';
      if (this.loginTry !== null && this.server) store.setServerPassword(this.server.id, this.loginTry);
      this.loginTry = null;
      connLog.add(`${this.server?.label ?? 'server'}: connected${this.reconnectAttempts ? ` (after ${this.reconnectAttempts} ${this.reconnectAttempts === 1 ? 'retry' : 'retries'})` : ''}`);
      // ServerConfig normally follows at once; a server that sends none still gets names
      setTimeout(() => { if (live() && !this.namesStarted) this.startNames(client); }, NAMES_WAIT_MS);
      void chatHistory.entered(this);
      this.syncedAt = Date.now();
      const rejoin = this.lostChannel;
      const back = this.disconnectInfo != null || rejoin != null;
      this.lostChannel = null;
      this.disconnectInfo = null;
      // After an automatic reconnect, stay on the channel chat that was open if it still exists
      const open = this.view.startsWith('ch:') && back ? Number(this.view.slice(3)) : null;
      this.view = `ch:${open != null && client.channels.has(open) ? open : client.self?.channelId ?? 0}`;
      sessions.onSynced(this);
      sounds.play('connected');
      for (const u of client.users.values()) this.lastChannel.set(u.session, u.channelId);
      // What we may do per channel, for menus (not rate limited by the server)
      for (const id of client.channels.keys()) client.requestPermissions(id);
      // The admin list is on the root channel; whoever may edit it keeps it current
      this.loadDescription(0);
      this.refreshAdmins();
      if (back) this.system(this.view, t('system.reconnected'));
      // Murmur puts registered users back in their last channel. Guests are where the server wants
      // new arrivals, and stay there. No pendingJoin: a refusal is only reported, without asking
      // for a password nobody wanted to enter.
      const toRoot = rejoin == null && !store.settings.lastChannel && client.self?.userId != null && !!client.self.channelId && client.channels.get(0)?.canEnter !== false;
      if (toRoot) client.joinChannel(0);
      // The chat follows us to the root, so the welcome text goes there
      if (!back && client.welcomeText) this.system(toRoot ? 'ch:0' : this.view, client.welcomeText, true);
      // Back to the channel we were in; the server may still refuse it
      if (rejoin != null && rejoin !== client.self?.channelId && client.channels.has(rejoin)) {
        this.pendingJoin = rejoin;
        client.joinChannel(rejoin);
      }
      // Your picture, kept on this device (servers drop it when you leave unless you are registered).
      // One the server kept is not sent again: Murmur would announce it to everyone once more.
      void ownAvatar.loaded.then(async () => {
        const bytes = ownAvatar.bytes;
        if (!live() || !bytes) return;
        if (await isDigest(client.self?.textureHash, bytes)) return;
        if (live() && ownAvatar.bytes === bytes) this.sendPicture(bytes);
      });
      this.mumpeer.hello();
      this.media.start();
      share.entered(this);
      textChannels.entered(this);
      bump();
    });
    client.on('pluginData', (sender, dataId, data) => {
      if (!live()) return;
      this.mumpeer.receive(sender, dataId, data);
      share.receive(this, sender, dataId, data);
      textChannels.receive(this, sender, dataId, data);
      files.receive(this, sender, dataId, data);
      reactions.receive(this, sender, dataId, data);
    });
    client.on('channel', ch => {
      // A description can return to earlier text, and so to a hash that must be fetchable again
      if (ch.description && ch.descriptionHash) this.requested.delete(descriptionTag(ch.id, ch.descriptionHash));
      if (live() && client.synced && !client.permissions.has(ch.id)) client.requestPermissions(ch.id);
      if (live() && client.synced) textChannels.channelChanged(this, ch.id);
      if (live() && client.synced && ch.id === 0) {
        this.rolesSending = false;
        clearTimeout(this.rolesTimer);
        this.loadDescription(0);
        this.publishAdmins(client);
      }
      bump();
    });
    client.on('acl', acl => {
      if (!live() || acl.channelId !== 0) return;
      this.adminList = rootAdmins(acl);
      this.rootAcl = acl;
      this.publishAdmins(client);
    });
    client.on('permissions', () => {
      if (!live()) return;
      this.checkAdmins(client);
      bump();
    });
    client.on('message', (name, msg) => {
      if (!live()) return;
      // Our permissions changed. The flush carries one channel; ask again for the others
      if (name === 'PermissionQuery' && msg.flush) {
        for (const id of client.channels.keys()) if (id !== msg.channel_id) client.requestPermissions(id);
      }
      // Follows ServerSync: only now is it known whether this server keeps the name's markup
      if (name === 'ServerConfig' && client.synced && !this.namesStarted) this.startNames(client);
      // Murmur sends everyone this, without a name, after the rules of a channel were saved
      if (name === 'ChannelState' && client.synced && msg.channel_id === 0 && msg.is_enter_restricted != null && msg.name == null) {
        this.adminsStale = true;
        this.checkAdmins(client);
      }
    });
    client.on('channelRemove', id => {
      if (!live()) return;
      if (this.userMove?.channelId === id && this.movingUsers) {
        failUserMove(this.userMove, t('move.removed'));
        this.updateUserMove();
      }
      chatHistory.forget(this, `ch:${id}`);
      textChannels.channelRemoved(this, id);
      // The chat on screen is gone: back to the channel we are in
      if (this.view === `ch:${id}`) this.view = `ch:${client.self?.channelId ?? 0}`;
      this.openTexts = this.openTexts.filter(x => x !== id);
      delete this.logs[`ch:${id}`];
      delete this.unread[`ch:${id}`];
      bump();
    });
    client.on('ping', rtt => { if (live()) this.rtt = rtt; });
    client.on('udp', bump);

    client.on('user', (user, changed, actor, isNew) => {
      if (!live()) return;
      if (this.movingUsers && this.userMove) {
        confirmUserMove(this.userMove, user.session, user.channelId);
        this.updateUserMove();
      }
      this.mumpeer.userChanged(user, !!isNew || changed.includes('userId'));
      chatHistory.userChanged(this, user);
      const self = client.self;
      if (changed.includes('comment') && user.commentHash) this.requested.delete(commentTag(user.session, user.commentHash));
      // Arrived: a picture removed and set again later has the same hash and must be fetched again
      if (changed.includes('texture') && user.textureHash) this.requested.delete(pictureTag(user.session, user.textureHash));
      if (user.session === client.session) {
        if (changed.includes('comment') || changed.includes('commentHash')) this.nameWrite = this.bannerWrite = null;
        // Murmur stores only what is written after registering, not the comment a guest already had
        if (client.synced && !isNew && changed.includes('userId') && user.userId != null) this.nameTask ??= 'persist';
        this.runNameTask(client);
      }
      // Also your own: after a change the server echoes a long comment as a hash only
      if (this.namesStarted && client.config.allowHtml !== false && user.commentHash && !user.comment) this.wantComment(client, user.session);
      const before = this.lastChannel.get(user.session);
      this.lastChannel.set(user.session, user.channelId);
      if (user.session === client.session && this.passwordTry?.id === user.channelId) {
        store.addToken(this.tokenKey, this.passwordTry.password);
        this.passwordTry = null;
      }
      if (client.synced && self && (isNew || changed.includes('channelId'))) {
        if (user.session === self.session) share.entered(this);
        else share.userMoved(this, user);
      }
      if (changed.includes('comment')) this.updateJoin(user);
      let flips = { mute: false, deaf: false };
      if (self && user.session === self.session) {
        const was = this.own;
        this.own = { mute: user.selfMute, deaf: user.selfDeaf };
        if (was) flips = { mute: was.mute !== user.selfMute, deaf: was.deaf !== user.selfDeaf };
        if (this.applied && (changed.includes('selfMute') || changed.includes('selfDeaf'))) {
          if (user.selfMute === this.applied.mute && user.selfDeaf === this.applied.deaf) flips = { mute: false, deaf: false };
          this.applied = null;
        }
      }
      if (client.synced && self && this.isVoice()) this.userSound(user.session === self.session, user, changed, actor, isNew, before, self.channelId, flips);
      if (client.synced && self) {
        if (isNew) {
          if (user.channelId === self.channelId) {
            const key = `ch:${self.channelId}`;
            const id = this.system(key, this.joinText(user));
            if (!user.comment && client.config.allowHtml !== false) {
              this.joinNotes.set(user.session, { key, id, timer: setTimeout(() => this.joinNotes.delete(user.session), JOIN_NAME_WAIT_MS) });
            }
          }
        } else if (changed.includes('userId') && user.userId != null) {
          const name = escapeHtml(store.displayName(user)), own = user.session === self.session;
          this.system(this.view, own ? t('system.youRegistered') : t('system.registered', { name }));
          // The id may have belonged to someone removed elsewhere
          this.refreshAdmins();
        } else if (changed.includes('userId')) {
          const name = escapeHtml(store.displayName(user)), own = user.session === self.session;
          this.system(this.view, own ? t('system.youUnregistered') : t('system.unregistered', { name }));
          // Removed from any client: the published roles and admins may still list the old id
          this.refreshAdmins();
        } else if (changed.includes('channelId')) {
          if (user.session === self.session) {
            // The chat follows our own channel moves only from the tab that is our channel (or when we asked to join from elsewhere); any other chat stays open
            if (this.view === `ch:${before}` || this.pendingJoin === user.channelId) this.selectView(`ch:${user.channelId}`, false);
            this.pendingJoin = null;
            this.system(`ch:${user.channelId}`, t('system.youJoined', { channel: escapeHtml(this.channel(user.channelId)?.name || t('userBar.root')) }));
          } else if (user.channelId === self.channelId) {
            this.system(`ch:${self.channelId}`, t('system.joined', { name: escapeHtml(store.displayName(user)) }));
          }
        }
      }
      bump();
    });

    client.on('userRemove', (user, actor, reason, ban) => {
      if (!live()) return;
      if (this.movingUsers && this.userMove) {
        failUserMove(this.userMove, t('move.disconnected'), user.session);
        this.updateUserMove();
      }
      this.updateJoin(user);
      chatHistory.userLeft(this, user);
      this.selectedUsers = this.selectedUsers.filter(id => id !== user.session);
      // We were kicked or banned; the server closes the connection right after
      if (user.session === client.session) {
        const kicker = actor != null ? client.users.get(actor) : undefined;
        const by = kicker ? store.displayName(kicker) : '';
        this.removedBy = { kind: ban ? 'banned' : 'kicked', by, reason };
        // Like the desktop client: being removed by the server ends the automatic retry
        this.noRetry = true;
      }
      const self = client.self;
      this.mumpeer.userLeft(user.session);
      share.userMoved(this, user, true);
      textChannels.userLeft(this, user.session);
      files.userLeft(this, user.session);
      if (self && user.session !== self.session && this.isVoice() && user.channelId === self.channelId) {
        const byOther = actor != null && actor !== user.session;
        sounds.play(ban ? 'userBanned' : byOther ? 'userKicked' : 'userDisconnected');
      }
      this.lastChannel.delete(user.session);
      if (self && user.channelId === self.channelId) {
        const kicker = actor != null && actor !== user.session ? client.users.get(actor) : undefined;
        const by = kicker ? store.displayName(kicker) : null;
        const params = { name: escapeHtml(store.displayName(user)), by: escapeHtml(by ?? '') };
        const what = !by ? t('system.left', params)
          : ban ? t('system.banned', params)
          : t('system.kicked', params);
        this.system(`ch:${self.channelId}`, `${what}${reason ? `: ${escapeHtml(reason)}` : ''}`);
      }
      const pic = this.pictures.get(user.session);
      if (pic) { URL.revokeObjectURL(pic.url); this.pictures.delete(user.session); }
      bump();
    });

    client.on('text', msg => {
      if (!live()) return;
      // From the server itself: where its media server is. Never shown
      if (msg.actor == null && isMediaTicket(msg.html)) {
        this.media.ticket(msg.html);
        return;
      }
      // Pieces of a file we asked for: never shown
      if (isPiece(msg.html)) {
        if (msg.actor != null) files.piece(this, msg.actor, msg.html);
        return;
      }
      const private_ = msg.actor != null && msg.actor !== client.session && !msg.channels.length && !msg.trees.length;
      const poke = private_ ? decodePoke(msg.html) : null;
      if (poke != null && msg.actor != null) {
        this.poked(msg.actor, poke);
        return;
      }
      this.receive(client, msg);
      if (msg.actor != null && msg.actor !== client.session) sounds.play(msg.channels.length || msg.trees.length ? 'message' : 'privateMessage');
    });

    client.on('permissionDenied', d => {
      if (!live()) return;
      // Only attribute a refusal when the server names the person. Other denials
      // remain in chat; an unconfirmed move times out without claiming success.
      if (this.movingUsers && this.userMove && d.session != null
        && !(d.session === client.session && d.permission === PERM.Enter && d.channelId === this.pendingJoin)
        && (d.permission === PERM.Move || d.permission === PERM.Enter || d.type === 2 || d.type === 9)
        && (d.channelId === this.userMove.channelId || this.userMove.people.some(p => p.id === d.session && p.channelId === d.channelId))) {
        failUserMove(this.userMove, denialText(d, this.channel(d.channelId!)?.name), d.session);
        this.updateUserMove();
      }
      const bannerWrite = this.bannerWrite;
      if (d.type === 4 && bannerWrite && Date.now() - bannerWrite.at < 5000) {
        this.bannerWrite = null;
        this.bannerColorOnly = true;
        this.system(this.view, t('system.bannerRefused'));
        this.writeComment(client, bannerWrite.base, bannerWrite.name);
        return;
      }
      const nameWrite = this.nameWrite;
      if (d.type === 4 && nameWrite && Date.now() - nameWrite.at < 5000) {
        this.nameWrite = null;
        store.setDisplayName(nameWrite.key, nameWrite.before);
        sounds.play('denied');
        this.system(this.view, t('system.nameTooLong'));
        return;
      }
      // A preview picture can exceed what the server accepts; the file alone still gets through
      const img = this.lastImageSend;
      if (d.type === 4 && img && Date.now() - img.at < 5000) {
        this.lastImageSend = null;
        this.system(this.logOf(img.key), t('system.previewRefused'));
        client.sendText(this.target(img.key), img.fallback);
        return;
      }
      // Refused at the door: the channel may have a password. Servers before 1.4 do not say
      // in advance which channels are locked, so this is also where those ask for it.
      if (d.type === 1 && d.permission === PERM.Enter && d.channelId != null && d.channelId === this.pendingJoin) {
        const wrong = this.passwordTry?.id === d.channelId;
        this.pendingJoin = null;
        this.dropPasswordTry(client);
        sounds.play('denied');
        this.askPassword(d.channelId, wrong);
        return;
      }
      if (d.channelId != null && d.channelId === this.pendingJoin) {
        this.pendingJoin = null;
        this.dropPasswordTry(client);
      }
      sounds.play('denied');
      const ch = d.channelId != null ? client.channels.get(d.channelId)?.name : undefined;
      this.system(this.view, escapeHtml(denialText(d, ch)));
    });

    client.on('reject', (type, reason) => {
      if (!live()) return;
      this.removedBy = null;
      // Except UsernameInUse (5), while the server still holds our dropped session, and ServerFull (6)
      this.noRetry = type !== 5 && type !== 6;
      this.disconnectInfo = { kind: 'rejected', by: '', reason };
      // WrongUserPW (3) and WrongServerPW (4)
      if (type === 3 || type === 4) {
        this.loginTry = null;
        this.passwordNeeded = { account: type === 3, wrong: !!this.server?.password };
      }
    });

    client.on('close', reason => {
      if (this.client !== client) return;
      this.resetUserMove();
      this.clearUserSelection();
      if (this.removedBy) this.disconnectInfo = this.removedBy;
      else if (!this.disconnectInfo && reason !== 'Disconnected') this.disconnectInfo = { kind: 'lost', by: '', reason };
      const kind = this.disconnectInfo?.kind;
      // A failed automatic attempt stays quiet; the sound played when the connection first ended
      if (client.synced || !this.reconnectAttempts) {
        sounds.play(kind === 'kicked' ? 'kicked' : kind === 'banned' ? 'banned' : kind === 'lost' ? 'connectionLost' : kind === 'rejected' ? 'error' : 'disconnected');
      }
      if (client.synced) this.lostChannel = client.self?.channelId ?? null;
      this.client = null;
      chatHistory.closed(this);
      share.closed(this);
      this.mumpeer.close();
      this.media.close();
      this.sharing = {};
      textChannels.closed(this);
      files.closed(this);
      reactions.closed(this);
      this.status = 'idle';
      this.error = reason === 'Disconnected' ? '' : reason;
      const retry = !this.noRetry && this.scheduleReconnect();
      connLog.add(`${this.server?.label ?? 'server'}: connection ended (${reason}); ${client.synced ? 'was connected' : 'before login'}; ${connLog.hidden ? 'page hidden' : 'page visible'}; ${retry ? `retry in ${this.reconnectDelay} s` : this.server?.autoReconnect === false ? 'automatic reconnect is off' : 'no retry'}`);
      sessions.onClosed(this, retry);
      this.tick++;
    });
  }

  // Presence sounds only come from the server where voice runs; others would be noise
  private isVoice(): boolean {
    return sessions.voiceId === this.server?.id;
  }

  // flips: which of your own mute and deafen really changed (and not by the app itself)
  private userSound(isSelf: boolean, user: User, changed: string[], actor: number | null, isNew: boolean, before: number | undefined, mine: number, flips: { mute: boolean; deaf: boolean }): void {
    if (isSelf) {
      const byOther = actor != null && actor !== user.session;
      if (changed.includes('channelId')) sounds.play(byOther ? 'moved' : 'switchedChannel');
      if (!byOther && flips.deaf) sounds.play(user.selfDeaf ? 'deafen' : 'undeafen');
      else if (!byOther && flips.mute) sounds.play(user.selfMute ? 'mute' : 'unmute');
      return;
    }
    const self = actor == null || actor === user.session;
    if (isNew) {
      if (user.channelId === mine) sounds.play('userConnected');
    } else if (changed.includes('channelId')) {
      if (user.channelId === mine) sounds.play(self ? 'userJoined' : 'userMovedIn');
      else if (before === mine) sounds.play(self ? 'userLeft' : 'userMovedOut');
    }
    if (changed.includes('recording') && user.channelId === mine) sounds.play(user.recording ? 'recordingStarted' : 'recordingStopped');
  }

  // ─── Descriptions and comments ──────────────────────────────────────────────

  // Long descriptions and comments are only announced by hash; fetch the text on demand
  loadDescription(id: number): void {
    const c = this.client?.channels.get(id);
    if (!c?.descriptionHash || c.description) return;
    const tag = descriptionTag(id, c.descriptionHash);
    if (this.requested.has(tag)) return;
    this.requested.add(tag);
    this.client!.requestBlob({ descriptions: [id] });
  }

  // For changes that rewrite the root description: false if its text does not arrive
  whenRootLoaded(ms = 5000): Promise<boolean> {
    const client = this.client;
    const root = client?.channels.get(0);
    if (!client || !root) return Promise.resolve(false);
    if (!root.descriptionHash || root.description) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => { off(); resolve(false); }, ms);
      const off = client.on('channel', ch => {
        if (ch.id !== 0 || !ch.description) return;
        clearTimeout(timer);
        off();
        resolve(true);
      });
      this.requested.delete(descriptionTag(0, root.descriptionHash!));
      this.loadDescription(0);
    });
  }

  loadComment(session: number): void {
    const u = this.client?.users.get(session);
    if (!u?.commentHash || u.comment) return;
    const tag = commentTag(session, u.commentHash);
    if (this.requested.has(tag)) return;
    this.requested.add(tag);
    this.client!.requestBlob({ comments: [session] });
  }

  // Object URL of someone's picture, or null for the letter instead. Pictures are only announced
  // by hash; the first call asks the server for them, and the view updates when they arrive.
  avatar(session: number | null | undefined): string | null {
    void this.tick;
    const client = this.client;
    if (!client || session == null) return null;
    if (session === client.session && ownAvatar.url) return ownAvatar.url;
    const u = client.users.get(session);
    if (!u) return null;
    if (!u.texture) {
      if (u.textureHash) this.wantPicture(session, u.textureHash);
      return null;
    }
    // Empty: the picture was removed
    if (!u.texture.length) return null;
    const have = this.pictures.get(session);
    if (have?.bytes === u.texture) return have.url;
    if (have) URL.revokeObjectURL(have.url);
    const url = URL.createObjectURL(new Blob([u.texture as BlobPart]));
    this.pictures.set(session, { bytes: u.texture, url });
    return url;
  }

  private wantPicture(session: number, hash: Uint8Array): void {
    const tag = pictureTag(session, hash);
    if (this.requested.has(tag)) return;
    this.requested.add(tag);
    this.wantedPictures.add(session);
    if (this.wantedPictures.size > 1) return;
    // Called while rendering: ask once the render is done, for everyone seen in it
    queueMicrotask(() => {
      const ids = [...this.wantedPictures];
      this.wantedPictures.clear();
      this.client?.requestBlob({ textures: ids });
    });
  }

  private dropPictures(): void {
    for (const p of this.pictures.values()) URL.revokeObjectURL(p.url);
    this.pictures.clear();
    this.wantedPictures.clear();
  }

  // Sends your picture if this server takes one that large (it drops larger ones without a word)
  sendPicture(bytes: Uint8Array): boolean {
    const client = this.client;
    if (!client || this.status !== 'connected') return false;
    const limit = client.config.imageMessageLength;
    if (limit > 0 && bytes.length > limit) return false;
    client.setTexture(bytes);
    return true;
  }

  register(session: number): void {
    this.client?.register(session);
  }

  // The server confirms nothing, so ask for the list again
  removeRegistration(id: number): void {
    this.client?.removeRegistration(id);
    this.client?.queryUserList();
    // Takes the id out of the published roles and admins before someone else is given it
    this.refreshAdmins();
  }

  /** Removes several; with `before`, only those not seen since then. */
  async removeRegistrations(people: Registration[], before: number | null): Promise<RemovalResult | null> {
    const client = this.client;
    if (!client) return null;
    const result = await removeSeveral(client, people, before);
    if (this.client === client) this.refreshAdmins();
    return result;
  }

  /** Renames a registration and reads the list again to see which name the server kept. */
  async renameRegistration(id: number, name: string): Promise<'renamed' | 'refused' | 'unknown'> {
    const client = this.client;
    if (!client) return 'unknown';
    const before = client.registeredNames.get(id);
    if (!client.renameRegistration(id, name)) return 'refused';
    // An answer to an earlier question would still have the old name
    await client.flushed();
    const list = await new Promise<RegisteredUser[] | null>(resolve => {
      const done = (l: RegisteredUser[] | null) => { off(); clearTimeout(timer); resolve(l); };
      const off = client.on('userList', done);
      const timer = setTimeout(done, 8000, null);
      client.queryUserList();
    });
    const kept = list?.find(u => u.id === id)?.name;
    if (!kept) return 'unknown';
    if (kept === name.trim() || (before != null && kept !== before)) return 'renamed';
    // For a taken name Murmur keeps the registration but still announces the new name for someone
    // online, who would go by another person's name until they reconnect. The old one again undoes it.
    if ([...client.users.values()].some(u => u.userId === id && u.name !== kept)) client.renameRegistration(id, kept);
    return 'refused';
  }

  // Servers without HTML remove the marker the chosen name travels in
  get canChooseName(): boolean {
    void this.tick;
    return this.status === 'connected' && this.client?.config.allowHtml !== false;
  }

  // Empty goes back to the account name
  setDisplayName(raw: string): void {
    const client = this.client;
    const self = client?.self;
    if (!client || !self || !this.canChooseName) return;
    const name = cleanDisplayName(raw);
    this.nameTask = { set: name === self.name ? '' : name };
    this.runNameTask(client);
  }

  private nameKey(self: User): string {
    return `${this.tokenKey}:${self.hash || `name:${self.name}`}`;
  }

  private startNames(client: MumbleClient): void {
    this.namesStarted = true;
    if (client.config.allowHtml === false) return;
    this.nameTask = 'restore';
    this.runNameTask(client);
    for (const u of client.users.values()) {
      if (u.session !== client.session && u.commentHash && !u.comment) this.wantComment(client, u.session);
    }
  }

  private runNameTask(client: MumbleClient): void {
    const self = client.self;
    const task = this.nameTask;
    if (!self || !task) return;
    if (self.commentHash && !self.comment) {
      this.loadComment(self.session);
      return;
    }
    // The banner is read from this device's storage, normally long before connecting
    if (!ownBanner.ready) {
      void ownBanner.loaded.then(() => { if (this.client === client) this.runNameTask(client); });
      return;
    }
    this.nameTask = null;
    const outdated = (name: string) => this.composeComment(self.comment, name) !== self.comment;
    if (task === 'persist') {
      if (self.comment || this.bannerMark()) this.writeComment(client, self.comment, self.chosenName);
      return;
    }
    if (task === 'banner') {
      if (outdated(self.chosenName)) this.writeComment(client, self.comment, self.chosenName);
      return;
    }
    const key = this.nameKey(self);
    // The server keeps a registered user's comment, so it is newer than this computer's copy,
    // also when the name was removed on another device. The banner is this device's.
    if (task === 'restore' && self.userId != null) {
      store.setDisplayName(key, self.chosenName);
      if (outdated(self.chosenName)) this.writeComment(client, self.comment, self.chosenName);
      return;
    }
    const saved = store.displayNames[key] ?? '';
    const name = task === 'restore' ? saved : task.set;
    store.setDisplayName(key, name);
    // Saved differs while an earlier change is still on its way back from the server
    if (name !== self.chosenName || name !== saved || outdated(name)) {
      if (name !== saved) this.nameWrite = { key, before: saved, at: Date.now() };
      this.writeComment(client, self.comment, name);
    }
  }

  private bannerMark(): string {
    return this.bannerColorOnly ? bannerMark({ color: ownBanner.color, image: null }) : ownBanner.mark;
  }

  private composeComment(base: string, name: string): string {
    return withBanner(withDisplayName(base, name), this.bannerMark());
  }

  // Every write of your own comment carries your chosen name and banner
  private writeComment(client: MumbleClient, base: string, name: string): void {
    this.bannerWrite = ownBanner.image && !this.bannerColorOnly ? { base, name, at: Date.now() } : null;
    client.setComment(this.composeComment(base, name));
  }

  // After the banner changed in the profile editor
  publishBanner(): void {
    const client = this.client;
    if (!client || this.status !== 'connected' || !this.namesStarted || client.config.allowHtml === false) return;
    this.bannerColorOnly = false;
    this.nameTask ??= 'banner';
    this.runNameTask(client);
  }

  private wantComment(client: MumbleClient, session: number): void {
    this.wantedComments.add(session);
    this.commentTimer ??= setTimeout(() => this.fetchComments(client), 0);
  }

  // A server full of long descriptions should not arrive all at once
  private fetchComments(client: MumbleClient): void {
    this.commentTimer = null;
    if (this.client !== client) return;
    const batch = [...this.wantedComments].slice(0, COMMENT_BATCH);
    for (const id of batch) {
      this.wantedComments.delete(id);
      this.loadComment(id);
    }
    if (this.wantedComments.size) this.commentTimer = setTimeout(() => this.fetchComments(client), COMMENT_PAUSE_MS);
  }

  // html comes from the rich editor, already sanitized XHTML
  setComment(html: string): void {
    const client = this.client;
    const self = client?.self;
    if (!client || !self) return;
    const task = typeof this.nameTask === 'object' ? this.nameTask : null;
    if (this.nameTask === 'banner') this.nameTask = null;
    if (task) {
      const key = this.nameKey(self);
      const before = store.displayNames[key] ?? '';
      if (task.set !== before) this.nameWrite = { key, before, at: Date.now() };
      store.setDisplayName(key, task.set);
      this.nameTask = null;
    }
    this.writeComment(client, html, task ? task.set : self.chosenName);
  }

  // Largest description or image message the server accepts (0: no limit)
  get htmlLimit(): number {
    void this.tick;
    return this.client?.config.imageMessageLength ?? 131072;
  }

  // ─── Chat ───────────────────────────────────────────────────────────────────

  // time: for messages from earlier, which go where they belong in the log. quiet: not counted as unread.
  private push(key: string, entry: Omit<ChatEntry, 'id' | 'time' | 'reactions'>, opts: { time?: number; quiet?: boolean; raw?: string; historyId?: string; reactions?: Reaction[] } = {}): number {
    // Assign first, then push through the stored proxy; pushing onto the raw array would not be reactive
    if (!this.logs[key]) this.logs[key] = [];
    const log = this.logs[key];
    const time = opts.time ?? Date.now();
    const author = entry.authorSession != null ? this.client?.users.get(entry.authorSession) : undefined;
    if (!entry.authorIdentity && author) entry = { ...entry, authorIdentity: chatAuthorKey(author) };
    let at = log.length;
    while (at > 0 && log[at - 1].time > time) at--;
    const id = nextId++;
    log.splice(at, 0, { ...entry, reactions: opts.reactions ?? [], id, time, historyId: opts.historyId });
    if (opts.raw !== undefined && !opts.quiet) chatHistory.record(this, key, opts.raw, log[at]);
    // Your own can land in a chat not on screen: a file that took long to read
    if (!opts.quiet && !entry.self && (sessions.active !== this || key !== this.view)) this.unread[key] = (this.unread[key] ?? 0) + 1;
    // Files announced just now; ones from earlier wait for a click
    if (!opts.quiet && !entry.self) for (const e of entry.embeds) if (e.file) files.offered(this, e.file, entry.authorSession);
    return id;
  }

  persistTextHistory(): Promise<void> { return textChannels.persist(this); }

  expireChat(now = Date.now()): void {
    for (const [key, entries] of Object.entries(this.logs)) {
      const kept = entries.filter(e => currentChatMessage(e.time, now, historyHours(store.settings.chatHistoryHours) * 60 * 60 * 1000));
      if (kept.length !== entries.length) this.logs[key] = kept;
      if (this.unread[key]) {
        const count = Math.min(this.unread[key], kept.filter(e => e.kind === 'text' && !e.self).length);
        if (count) this.unread[key] = count;
        else delete this.unread[key];
      }
    }
    textChannels.expire(this, now);
  }

  // Stored HTML is sanitized again; authors reconnect by identity, never by old session numbers.
  restoreChat(key: ViewKey, message: SavedMessage): void {
    const render: (raw: string, hosts: string[], inlineImages?: boolean) => ReturnType<typeof renderIncoming> = renderIncoming;
    if (!currentChatMessage(message.time, Date.now(), historyHours(store.settings.chatHistoryHours) * 60 * 60 * 1000) || this.logs[key]?.some(e => e.historyId === message.id)) return;
    this.push(key, { kind: 'text', author: message.author, authorSession: null, authorIdentity: message.authorIdentity, self: message.self,
      ref: message.tree ? undefined : messageRef(message.raw), tree: message.tree, ...render(message.raw, store.trustedHosts, true) },
      { time: message.time, quiet: true, historyId: message.id, reactions: message.reactions && copyReactions(message.reactions) });
  }

  // A text channel message: live, kept from earlier, or handed over by another client
  addText(m: TextMsg, self: boolean, quiet: boolean, sender: number | null = null): void {
    const client = this.client;
    if (!client) return;
    const online = sender != null ? client.users.get(sender) : self ? client.self : m.k ? [...client.users.values()].find(u => u.hash === m.k) : undefined;
    this.push(`ch:${m.c}`, {
      kind: 'text', author: online ? store.displayName(online) : m.n, authorSession: online?.session ?? null, self, ref: textRef(m.i),
      authorIdentity: online ? chatAuthorKey(online) : m.k ? `hash:${m.k}` : undefined,
      ...renderIncoming(m.h, store.trustedHosts, true)
    }, { time: m.t, quiet, reactions: m.x && copyReactions(m.x) });
  }

  private joinText(user: User): string {
    return t('system.connected', { name: escapeHtml(store.displayName(user)) });
  }

  // Rewrites the person's "connected" line once their chosen name is known
  private updateJoin(user: User): void {
    const note = this.joinNotes.get(user.session);
    if (!note) return;
    clearTimeout(note.timer);
    this.joinNotes.delete(user.session);
    const entry = this.logs[note.key]?.find(e => e.id === note.id);
    if (entry) entry.html = this.joinText(user);
  }

  private system(key: string, html: string, trusted = false): number {
    const rendered = trusted ? renderIncoming(html, store.trustedHosts) : { html, embeds: [] };
    return this.push(key, { kind: 'system', author: '', authorSession: null, self: false, ...rendered });
  }

  private receive(client: MumbleClient, msg: TextMessage): void {
    const self = client.self;
    const sender = msg.actor != null ? client.users.get(msg.actor) : undefined;
    let key: string;
    if (msg.actor == null) key = this.view;
    // Sent to a tree: it is ours through the channel we are in, whichever channel it names
    else if (msg.trees.length) key = `ch:${self?.channelId ?? 0}`;
    else if (msg.channels.length) key = `ch:${msg.channels[0]}`;
    else key = `dm:${msg.actor}`;

    const rendered = renderIncoming(msg.html, store.trustedHosts, msg.actor != null);
    if (msg.actor == null) {
      this.push(key, { kind: 'system', author: '', authorSession: null, self: false, ...rendered });
    } else {
      this.push(key, { kind: 'text', author: sender ? store.displayName(sender) : `#${msg.actor}`, authorSession: msg.actor, self: false,
        ...(msg.trees.length ? { tree: this.sentTree(msg.trees) } : { ref: messageRef(msg.html) }), ...rendered }, { raw: msg.html });
    }
  }

  // A poke: a popup for them in mumh5, a private message in other clients
  poke(target: number, text: string): void {
    const client = this.client;
    const user = client?.users.get(target);
    if (!client || !user || this.status !== 'connected') return;
    client.sendText({ users: [target] }, encodePoke(text));
    sounds.play('messageSent');
    const note = text.trim();
    this.system(`dm:${target}`, `${t('system.youPoked', { name: escapeHtml(store.displayName(user)) })}${note ? ': ' + escapeHtml(note) : ''}`);
  }

  private poked(from: number, note: string): void {
    const user = this.client?.users.get(from);
    const name = user ? store.displayName(user) : `#${from}`;
    this.system(`dm:${from}`, `${t('poke.one', { name: escapeHtml(name) })}${note ? ': ' + escapeHtml(note) : ''}`);
    // Newest last; a flood keeps only the most recent ones
    ui.pokes = [...ui.pokes, { id: nextId++, server: this.server?.id ?? '', serverName: this.server?.label || this.server?.host || '', from, name, note, time: Date.now() }].slice(-20);
    sounds.play('poke');
    desktop?.attention();
    notifyPoke(t('poke.one', { name }), note);
  }

  // Opening a server marks what is on screen as read
  markVisibleRead(): void {
    delete this.unread[this.view];
  }

  // reveal: false when the server moved you, which should not pull you off the home screen
  selectView(key: ViewKey, reveal = true): void {
    this.view = key;
    const id = key.startsWith('ch:') ? Number(key.slice(3)) : null;
    const text = id != null && this.isText(id) ? id : null;
    // Without tabs nothing could close a text channel again, so only the one on screen counts as open
    if (!ui.chatTabs) this.openTexts = text != null ? [text] : [];
    else if (text != null && !this.openTexts.includes(text)) this.openTexts.push(text);
    if (key.startsWith('dm:')) {
      if (!this.logs[key]) this.logs[key] = [];
      chatHistory.record(this, key, '');
    }
    delete this.unread[key];
    if (reveal) sessions.homeShown = false;
  }

  // After writing to a voice channel you are not in: Murmur delivers it to the people inside and
  // nothing comes back, so there is no chat for it; the answer is a note in the chat on screen.
  sentToChannel(id: number): void {
    const c = this.channel(id);
    this.system(this.view, t('system.sentTo', { channel: escapeHtml(c ? c.name || t('userBar.root') : `#${id}`) }));
  }

  // Closes the tab of a text channel
  closeTextChat(id: number): void {
    this.openTexts = this.openTexts.filter(x => x !== id);
    delete this.unread[`ch:${id}`];
    if (this.view === `ch:${id}`) this.view = `ch:${this.self?.channelId ?? 0}`;
  }

  // Hides a direct chat; opening it or receiving a message restores its retained history.
  closeDm(key: `dm:${number}`): void {
    chatHistory.hide(this, key);
    delete this.logs[key];
    delete this.unread[key];
    if (this.view === key) this.view = `ch:${this.self?.channelId ?? 0}`;
  }

  deleteDm(key: `dm:${number}`): void {
    chatHistory.forget(this, key);
    this.closeDm(key);
  }

  // The view follows once the server confirms the move (see the 'user' handler). Murmur
  // silently drops own state changes sent too quickly (leaky bucket, about one per second),
  // so an unconfirmed join is sent once more before giving up.
  joinChannel(id: number): void {
    const client = this.client;
    if (!client) return;
    if (this.self?.channelId !== id && client.channels.get(id)?.canEnter === false && this.passwordTry?.id !== id) {
      this.askPassword(id);
      return;
    }
    // Joining a channel is where you want to talk: voice moves to this server
    sessions.setVoice(this);
    if (this.self?.channelId === id) {
      this.selectView(`ch:${id}`);
      return;
    }
    this.pendingJoin = id;
    client.joinChannel(id);
    const moved = () => this.client !== client || this.pendingJoin !== id || client.self?.channelId === id;
    setTimeout(() => {
      if (moved()) return;
      client.joinChannel(id);
      setTimeout(() => {
        if (moved()) return;
        this.pendingJoin = null;
        this.dropPasswordTry(client);
        this.system(this.view, t('system.notMoved', { channel: escapeHtml(client.channels.get(id)?.name || t('userBar.root')) }));
      }, 1500);
    }, 1200);
  }

  // ─── Channel passwords and admins ───────────────────────────────────────────

  // Passwords are kept per address, so editing a saved server never sends them somewhere else
  private get tokenKey(): string {
    return this.server ? hostKey(this.server) : '';
  }

  /** After a saved token was removed: sends the server the ones that are left, and a password being tried. */
  resendTokens(key: string): void {
    if (this.tokenKey !== key) return;
    this.client?.setTokens([...store.tokensFor(key), ...(this.passwordTry ? [this.passwordTry.password] : [])]);
  }

  ownTokens(): string[] {
    return store.tokensFor(this.tokenKey);
  }

  // A client cannot tell a password from a channel that is simply closed to it
  private askPassword(id: number, wrong = false): void {
    const client = this.client;
    const name = this.client?.channels.get(id)?.name || t('userBar.root');
    const batch = this.userMove?.channelId === id ? this.userMove : null;
    const person = batch?.people.find(p => p.id === this.self?.session && (p.status === 'pending' || p.status === 'password'));
    if (person) person.status = 'password';
    let submitted = false;
    ui.prompt = {
      title: t('password.join', { name }), label: t('password.label'), confirm: t('perm.enter'), input: 'password',
      text: wrong ? t('password.wrong') : t('password.locked'),
      onsubmit: password => {
        if (!password || this.client !== client || (person && this.userMove !== batch)) return;
        submitted = true;
        if (person && this.userMove === batch) { person.status = 'pending'; this.timeUserMove(); }
        this.enterWithPassword(id, password);
      },
      oncancel: () => {
        if (!submitted && person && this.userMove === batch) {
          failUserMove(batch!, t('move.cancelled'), person.id);
          this.updateUserMove();
        }
      }
    };
  }

  // The token goes first: the server handles it before the move that follows
  private enterWithPassword(id: number, password: string): void {
    const client = this.client;
    if (!client || !password) return;
    this.passwordTry = { id, password };
    client.setTokens([...store.tokensFor(this.tokenKey), password]);
    this.joinChannel(id);
  }

  private dropPasswordTry(client: MumbleClient): void {
    if (!this.passwordTry) return;
    this.passwordTry = null;
    client.setTokens(store.tokensFor(this.tokenKey));
  }

  // After setting a password: keep it, so this person is not locked out without Write later
  rememberChannelPassword(password: string, previous = ''): void {
    if (previous) store.removeToken(this.tokenKey, previous);
    if (password) store.addToken(this.tokenKey, password);
    this.client?.setTokens(store.tokensFor(this.tokenKey));
  }

  // Call before creating the channel: the server only takes rules on a channel that exists
  passwordForNewChannel(parent: number, name: string, password: string): void {
    const client = this.client;
    if (!client) return;
    this.rememberChannelPassword(password);
    const known = new Set(client.channels.keys());
    let id: number | null = null;
    const offs: (() => void)[] = [];
    const done = () => { clearTimeout(timer); offs.forEach(off => off()); };
    const timer = setTimeout(() => {
      done();
      // A channel that looks protected but is not must not go unnoticed
      if (id != null && this.client === client) this.system(this.view, t('system.passwordNotSet', { name: escapeHtml(name) }));
    }, 8000);
    offs.push(client.on('channel', ch => {
      if (id != null || known.has(ch.id) || ch.parent !== parent || ch.name !== name) return;
      id = ch.id;
      client.queryAcl(id);
    }));
    offs.push(client.on('acl', acl => {
      if (acl.channelId !== id) return;
      done();
      client.saveAcl(withPassword(acl, password));
    }));
  }

  // Asks for the root rules if we may read them; the answer updates the published list
  refreshAdmins(): void {
    const client = this.client;
    if (client?.can(0, PERM.Write)) client.queryAcl(0);
  }

  // Waits until we know again whether we may read the root rules
  private checkAdmins(client: MumbleClient): void {
    if (!this.adminsStale || client.can(0, PERM.Write) == null) return;
    this.adminsStale = false;
    this.refreshAdmins();
  }

  private publishAdmins(client: MumbleClient): void {
    const ids = this.adminList;
    const root = client.channels.get(0);
    if (!ids || !root || client.config.allowHtml === false || this.rolesSending) return;
    // Rewriting a description we have not read yet would erase it
    if (root.descriptionHash && !root.description) {
      this.loadDescription(0);
      return;
    }
    this.adminList = null;
    const acl = this.rootAcl;
    this.rootAcl = null;
    const doc = parseRoles(root.description);
    const next = withRoles(withAdmins(root.description, ids), doc && acl ? refreshDoc(doc, acl) : doc);
    const limit = /<img/i.test(next) ? client.config.imageMessageLength : client.config.messageLength;
    if (next !== root.description && (!limit || next.length <= limit)) client.updateChannel(0, { description: next });
  }

  // Rules first, then the names and members everyone can read. A problem comes back as text.
  saveRoles(acl: ChannelAcl, doc: RoleDoc): string | null {
    const client = this.client;
    const root = client?.channels.get(0);
    if (!client || !root) return t('stats.notConnected');
    if (root.descriptionHash && !root.description) {
      this.loadDescription(0);
      return t('roles.stillLoading');
    }
    if (client.config.allowHtml === false) {
      client.saveAcl(acl);
      this.system(this.view, t('roles.savedNoHtml'));
      return null;
    }
    const next = withRoles(withAdmins(root.description, parseAdmins(root.description)), doc);
    const limit = client.config.imageMessageLength;
    if (limit && next.length > limit) return t('roles.tooMuch', { n: next.length, limit });
    this.adminList = null;
    this.rootAcl = null;
    client.saveAcl(acl);
    if (next !== root.description) {
      this.rolesSending = true;
      clearTimeout(this.rolesTimer);
      // If the server refuses it no answer comes
      this.rolesTimer = setTimeout(() => { this.rolesSending = false; }, 8000);
      client.updateChannel(0, { description: next });
    }
    this.refreshAdmins();
    return null;
  }

  // The root rules as they are now. The ping comes first: the answer to an earlier query could
  // still be on its way and would hide a change just saved.
  async readRootAcl(ms = 5000): Promise<ChannelAcl | null> {
    const client = this.client;
    if (!client) return null;
    await Promise.race([client.flushed(), new Promise(r => setTimeout(r, ms))]);
    return new Promise(resolve => {
      const timer = setTimeout(() => { off(); resolve(null); }, ms);
      const off = client.on('acl', a => {
        if (a.channelId !== 0) return;
        clearTimeout(timer);
        off();
        resolve(a);
      });
      client.queryAcl(0);
    });
  }

  keepsRootWrite(acl: ChannelAcl): boolean {
    const me = this.client?.self;
    if (!me || me.userId === 0) return true;
    const level = { channelId: 0, name: 'Root', inheritAcls: acl.inheritAcls, rules: acl.acls, groups: acl.groups };
    const who = { userId: me.userId, hash: me.hash, channelId: me.channelId, tokens: this.ownTokens(), strong: false };
    return !!(effectivePermissions([level], who, () => null) & PERM.Write);
  }

  // Applied to the newest rules, so what another admin saved meanwhile stays
  async changeMembers(changes: { group: string; userId: number; on: boolean }[]): Promise<ChannelAcl | null> {
    const fresh = await this.readRootAcl();
    if (!fresh || !(await this.whenRootLoaded())) {
      this.system(this.view, t('roles.readFailed'));
      return null;
    }
    const next = changes.reduce((acl, c) => setMember(acl, c.group, c.userId, c.on), fresh);
    const roles = rolesFromAcl(next, this.roleDoc);
    const ready = prepareRoles(next, roles);
    if (this.keepsRootWrite(fresh) && !this.keepsRootWrite(ready)) {
      this.system(this.view, t('roles.wouldLose'));
      return null;
    }
    const problem = this.saveRoles(ready, docFromRoles(roles.map(r => ({ ...r, m: isBuiltinRole(r.g) ? [] : roleMembers(ready, r.g) }))));
    if (problem) {
      this.system(this.view, escapeHtml(problem));
      return null;
    }
    return ready;
  }

  private target(key: string): { channels?: number[]; users?: number[]; trees?: number[] } {
    const [kind, id] = key.split(':');
    if (kind === 'tree') return { trees: [Number(id)] };
    return kind === 'ch' ? { channels: [Number(id)] } : { users: [Number(id)] };
  }

  // Where a message to `key` and notes about it show. One to a channel with its subchannels ("tree:<id>")
  // shows in the chat of the channel you are in, as it does for its readers.
  private logOf(key: string): ViewKey {
    return key.startsWith('tree:') ? `ch:${this.client?.self?.channelId ?? 0}` : key as ViewKey;
  }

  // Says why something was not sent: to whoever asked, if it can still show it, else as a note. A tree and
  // a voice channel you are not in have no chat of their own, so that note goes to the chat on screen.
  private notSent(key: string, text: string, onproblem?: OnProblem): void {
    if (onproblem?.(text)) return;
    const [kind, id] = key.split(':');
    const noChat = kind === 'tree' || (kind === 'ch' && !this.isText(Number(id)) && Number(id) !== this.client?.self?.channelId);
    this.system(noChat ? this.view : key, escapeHtml(text));
  }

  // Send HTML to a view or a tree and echo it locally (the server does not echo our messages).
  // follow: opens the chat a message to a tree shows in, so it and a refusal are seen. Only right at the
  // click: later you may be writing elsewhere, and the message box keeps its text when the chat changes
  sendHtml(html: string, key: string = this.view, onproblem?: OnProblem, follow = true): boolean {
    const client = this.client;
    if (!client || this.status !== 'connected') return false;
    if (key.startsWith('dm:') && !this.user(Number(key.slice(3)))) return false;
    if (key.startsWith('ch:') && this.isText(Number(key.slice(3)))) {
      if (html.length > MAX_HTML) {
        this.system(key, t('system.tooLongText', { n: html.length, limit: MAX_HTML }));
        return false;
      }
      // Shown in the log by the text channel code once it is on its way
      textChannels.post(this, Number(key.slice(3)), html).then(problem => { if (problem) this.system(key, escapeHtml(problem)); });
      sounds.play('messageSent');
      return true;
    }
    const limit = /<img/i.test(html) ? client.config.imageMessageLength : client.config.messageLength;
    if (limit && html.length > limit) {
      const text = t('system.tooLongServer', { n: html.length, limit });
      this.notSent(key, text, onproblem);
      return false;
    }
    const tree = key.startsWith('tree:') ? this.sentTree([Number(key.slice(5))]) : undefined;
    const log = this.logOf(key);
    if (tree && follow && this.view !== log) this.selectView(log, false);
    const entryId = nextId;
    client.sendText(this.target(key), html);
    sounds.play('messageSent');
    const rendered = renderIncoming(html, store.trustedHosts, true);
    // No reactions in a tree: they go to the people of one channel
    this.push(log, { kind: 'text', author: client.self ? store.displayName(client.self) : '', authorSession: client.session, self: true,
      ...(tree ? { tree } : { ref: messageRef(html) }), ...rendered });
    chatHistory.record(this, log, html, this.logs[log].find(e => e.id === entryId));
    return true;
  }

  private sentTree(ids: number[]): SentTree {
    return { all: ids.includes(0), name: ids.map(id => this.channel(id)?.name ?? `#${id}`).join(', ') };
  }

  // The reactions of a message changed: keep them with the saved history
  reacted(key: string, entry: ChatEntry): void {
    const channel = key.startsWith('ch:') ? Number(key.slice(3)) : NaN;
    if (this.isText(channel) && entry.ref?.startsWith('t:')) textChannels.reacted(this, channel, entry.ref.slice(2), entry.reactions);
    else chatHistory.reacted(this, key, entry);
  }

  // Reactions need plugin data, so a 1.4 server; only mumh5 clients see them
  get canReact(): boolean {
    void this.tick;
    return reactions.supported(this);
  }

  // Adds or removes your reaction to a message; on left out toggles it
  react(key: string, entryId: number, emoji: string, on?: boolean): void {
    reactions.toggle(this, key, entryId, emoji, on);
  }

  // The longest text message (HTML, no pictures) the chat at `key` takes; 0 when not known
  messageLimit(key: string = this.view): number {
    if (key.startsWith('ch:') && this.isText(Number(key.slice(3)))) return MAX_HTML;
    return this.client?.config.messageLength ?? 0;
  }

  sendText(text: string, key: string = this.view, onproblem?: OnProblem): boolean {
    const trimmed = text.trim();
    return trimmed ? this.sendHtml(textToHtml(trimmed), key, onproblem) : false;
  }

  // Pictures that fit as they are go inline, like a pasted picture in the desktop client, and
  // everyone sees them. Everything else is announced in the chat and sent to mumh5 users who
  // ask for it, through the server (see files.svelte.ts); other clients get a preview picture.
  // The caption (plain text) goes above the first file that is sent, in the same message.
  // Returns how many were sent; onproblem takes the reason for each that was not.
  async sendFiles(list: File[], key: string = this.view, caption = '', onproblem?: OnProblem): Promise<number> {
    const client = this.client;
    if (!client || (key.startsWith('dm:') && !this.user(Number(key.slice(3))))) return 0;
    if (key.startsWith('tree:') && this.view !== this.logOf(key)) this.selectView(this.logOf(key), false);
    let sent = 0;
    const textKey = key.startsWith('ch:') && this.isText(Number(key.slice(3)));
    const cfg = client.config;
    // 0 means no limit; stay reasonable anyway
    const limit = textKey ? MAX_HTML : cfg.imageMessageLength || 1024 * 1024;
    let lead = caption.trim() ? textToHtml(caption.trim()) : '';
    // A message of its own when it is long (what remains without the picture must fit the text limit),
    // or links to media: a picture beside a link to a trusted host counts as its thumbnail and is hidden
    const textLimit = this.messageLimit(key);
    const apart = (textLimit > 0 && lead.length > textLimit / 2)
      || renderIncoming(lead, []).embeds.some(e => e.kind === 'image' || e.kind === 'video' || e.kind === 'audio');
    if (lead && !apart) lead += '<br/>';
    const post = (html: string) => {
      if (lead && apart) this.sendHtml(lead, key, onproblem, false);
      if (this.sendHtml(apart ? html : lead + html, key, onproblem, false)) sent++;
      lead = '';
    };
    for (const file of list) {
      const room = limit - 64 - (apart ? 0 : lead.length);
      const alt = escapeHtml(file.name);
      if (!textKey && cfg.allowHtml === false) {
        this.notSent(key, t('system.noFiles'), onproblem);
        return sent;
      }
      if (file.type.startsWith('image/')) {
        const uri = await originalImage(file, room - alt.length);
        if (uri) { post(`<img src="${uri}" alt="${alt}"/>`); continue; }
      }
      if (!files.supported(this)) {
        // Old servers: no requests between clients, so pictures go scaled and other files not at all
        const uri = file.type.startsWith('image/') ? await makeInlineImage(file, room - alt.length) : null;
        if (uri) post(`<img src="${uri}" alt="${alt}"/>`);
        else this.notSent(key, t('system.oldServer', { name: file.name }), onproblem);
        continue;
      }
      const job: FileJob = { id: nextId++, key, name: file.name, progress: 0 };
      this.preparing.push(job);
      const meta = await files.share(this, file, p => {
        const live = this.preparing.find(j => j.id === job.id);
        if (live) live.progress = p;
      });
      this.preparing = this.preparing.filter(j => j.id !== job.id);
      if (typeof meta === 'string') {
        this.notSent(key, meta, onproblem);
        sounds.play('uploadFailed');
        continue;
      }
      // What other clients show; mumh5 shows its own card instead
      const visible = `<b>${escapeHtml(meta.n)}</b> (${formatBytes(meta.s)}, file shared with mumh5)`;
      const plain = announce(meta, visible);
      let preview: string | null = null;
      if (store.settings.sendThumbnails) {
        const budget = Math.min(room, 100000) - plain.length;
        const kind = fileKind(meta);
        preview = kind === 'image' ? await makeInlineImage(file, budget) : kind === 'video' ? await videoPoster(file, budget) : null;
      }
      const html = preview ? announce(meta, `${visible}<br/><img src="${preview}"/>`) : plain;
      if (preview) this.lastImageSend = { key, fallback: apart ? plain : lead + plain, at: Date.now() };
      post(html);
    }
    return sent;
  }

  // ─── Voice state and moderation ─────────────────────────────────────────────

  setSharing(session: number, kind: ShareKind | false): void {
    if (kind) this.sharing[session] = kind;
    else delete this.sharing[session];
  }
  clearSharing(): void { this.sharing = {}; }

  // The choice is remembered, so it also works while disconnected and carries to the next connect
  setSelfMute(v: boolean) {
    sessions.mute = v;
    if (!v) sessions.deaf = false;
    this.client?.setSelfMute(v);
  }
  setSelfDeaf(v: boolean) {
    sessions.deaf = v;
    if (v) sessions.mute = true;
    this.client?.setSelfDeaf(v);
  }

  // Mute and deafen set by the app rather than by a click, confirmed without a sound
  applyOwnState(mute: boolean, deaf: boolean): void {
    if (!this.client) return;
    const mark = { mute, deaf };
    this.applied = mark;
    this.client.send('UserState', { self_mute: mute, self_deaf: deaf });
    // No confirmation comes when nothing changed; a later click must not be silenced by this
    setTimeout(() => { if (this.applied === mark) this.applied = null; }, 3000);
  }

  kick(session: number, reason: string, ban = false) { this.client?.kick(session, reason, ban); }
  setServerMute(session: number, v: boolean) { this.client?.setUserState(session, { mute: v }); }
  setServerDeaf(session: number, v: boolean) { this.client?.setUserState(session, { deaf: v }); }
  setPrioritySpeaker(session: number, v: boolean) { this.client?.setUserState(session, { priority_speaker: v }); }
  liftSuppress(session: number) { this.client?.setUserState(session, { suppress: false }); }
  // Empties another person's comment and picture; an emptied comment also drops the display name and banner kept in it
  resetContent(session: number) {
    const u = this.client?.users.get(session);
    const state = u && resetContentState(u);
    if (state) this.client?.setUserState(session, state);
  }
  moveUser(session: number, channelId: number) { this.client?.setUserState(session, { channel_id: channelId }); }
}

// ─── Several servers at once ───────────────────────────────────────────────────
// Every server has its own Session. Text works on all of them; voice runs on one (like
// Discord): the server where you last joined a channel. On the others you are shown as
// deafened, so nobody expects you to hear them, and your state is restored when voice returns.

class Sessions {
  list = $state<Session[]>([]);
  activeId = $state<string | null>(null);
  voiceId = $state<string | null>(null);
  private idle = new Session();
  // Self mute/deaf as the user last chose it, like the desktop client: shown and toggled
  // while disconnected and applied to servers when they connect
  mute = $state(false);
  deaf = $state(false);
  // Self mute/deaf before we deafened a background server, to restore later
  private saved = new Map<Session, { mute: boolean; deaf: boolean }>();

  // The home screen over a connected server, which keeps running behind it
  homeShown = $state(false);

  get active(): Session {
    return this.list.find(s => s.server?.id === this.activeId) ?? this.idle;
  }

  byServer(id: string): Session | undefined {
    return this.list.find(s => s.server?.id === id);
  }

  // Entries with the same address share their tokens, so every connection to it is told
  removeToken(key: string, token: string): void {
    store.removeToken(key, token);
    for (const s of this.list) s.resendTokens(key);
  }

  // Your picture for every server: saved here and sent to the ones you are on (null removes it)
  async setAvatar(bytes: Uint8Array | null): Promise<void> {
    await ownAvatar.save(bytes);
    for (const s of this.list) if (s.status === 'connected') s.sendPicture(bytes ?? new Uint8Array(0));
  }

  // Your banner for every server, published in your comment on the ones you are on
  async setBanner(banner: Banner, source?: BannerSource | null): Promise<void> {
    await ownBanner.save(banner, source);
    for (const s of this.list) s.publishBanner();
  }

  // Show a server, connecting if needed
  open(server: SavedServer): void {
    // A server added for you (the site's default) has no name yet; pick one first
    if (!server.username.trim()) {
      ui.editServer = server;
      return;
    }
    let s = this.byServer(server.id);
    this.activeId = server.id;
    this.homeShown = false;
    s?.markVisibleRead();
    if (!s) {
      s = new Session();
      this.list.push(s);
      s = this.list[this.list.length - 1];
    }
    // One waiting for a password asks for it now, rather than trying the refused one again
    if (s.status === 'idle' && !s.passwordNeeded) s.connect(server);
  }

  // At start: connect the servers marked for it, showing the first of them
  connectOnStart(servers: SavedServer[]): void {
    const auto = servers.filter(s => s.autoConnect);
    for (const s of auto) this.open(s);
    if (auto.length) this.select(auto[0].id);
  }

  select(id: string): void {
    this.activeId = id;
    this.homeShown = false;
    this.active.markVisibleRead();
  }

  close(id: string): void {
    const s = this.byServer(id);
    if (!s) return;
    s.disconnect();
    this.list = this.list.filter(x => x !== s);
    if (this.activeId === id) this.activeId = this.list.find(x => x.status !== 'idle')?.server?.id ?? null;
  }

  get voiceSession(): Session | undefined {
    return this.list.find(s => s.server?.id === this.voiceId);
  }

  onSynced(s: Session): void {
    const want = { mute: this.mute, deaf: this.deaf };
    // Voice may have waited here through an automatic reconnect
    if (!this.voiceId || this.voiceId === s.server?.id || !this.voiceSession?.client) {
      this.setVoice(s, true);
      if (want.mute) s.applyOwnState(true, want.deaf);
    } else {
      this.toBackground(s);
      // A fresh login is unmuted; restore the user's choice when voice comes here
      if (this.saved.has(s)) this.saved.set(s, want);
    }
  }

  // retrying: the server reconnects by itself, so voice waits for it (joining a channel elsewhere takes it)
  onClosed(s: Session, retrying = false): void {
    this.saved.delete(s);
    if (this.voiceId !== s.server?.id) return;
    voice.detach(retrying);
    if (retrying) return;
    // Hand voice to another connected server, if any
    const next = this.list.find(x => x !== s && x.client && x.status === 'connected');
    this.voiceId = null;
    share.voiceMoved(null);
    if (next) this.setVoice(next);
  }

  setVoice(s: Session, first = false): void {
    const id = s.server?.id ?? null;
    if (!id || (this.voiceId === id && !first)) return;
    const prev = this.voiceSession;
    if (prev && prev !== s) {
      voice.detach();
      this.toBackground(prev);
    }
    this.voiceId = id;
    share.voiceMoved(s);
    this.fromBackground(s);
    if (s.client) voice.attach(s.client);
  }

  private toBackground(s: Session): void {
    const self = s.client?.self;
    if (!s.client || !self || this.saved.has(s)) return;
    this.saved.set(s, { mute: self.selfMute, deaf: self.selfDeaf });
    if (!self.selfDeaf) s.client.setSelfDeaf(true);
  }

  nudgeAll(): void {
    for (const s of this.list) s.nudge();
  }

  private fromBackground(s: Session): void {
    const prev = this.saved.get(s);
    this.saved.delete(s);
    if (!prev || !s.client || prev.deaf) return;
    s.applyOwnState(prev.mute, false);
  }
}

export const sessions = new Sessions();

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sessions.nudgeAll(); });
  window.addEventListener('online', () => sessions.nudgeAll());
  window.addEventListener('pageshow', e => { if (e.persisted) sessions.nudgeAll(); });
}

// The session of the server on screen. Forwards to the active Session so components keep
// using `session.x`; methods are bound to the real instance so async work stays with its server.
export const session = new Proxy({} as Session, {
  get(_t, prop) {
    const a = sessions.active;
    const v = Reflect.get(a, prop, a);
    return typeof v === 'function' ? v.bind(a) : v;
  },
  set(_t, prop, value) {
    return Reflect.set(sessions.active, prop, value, sessions.active);
  }
});
