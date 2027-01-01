import { Emitter } from './emitter.ts';
import { parseLastSeen, type RegisteredUser } from './registered.ts';
import { banFromWire, banToWire, type Ban } from './bans.ts';
import { FrameReader, frame, type Codec, type MessageName } from './proto.ts';
import type { Transport } from './transport.ts';
import { LinkMeter } from './link-quality.ts';
import { PingAverage } from './ping-average.ts';
import { BulkPace } from './bulk-pace.ts';
import { PluginPace } from './plugin-pace.ts';
import { labelNames, parseDisplayName } from './display-name.ts';

export const CLIENT_RELEASE = 'mumh5 0.2.0';
const VERSION = { major: 1, minor: 5, patch: 0 };
// Often enough for the connection wave to follow the link
const PING_INTERVAL_MS = 5000;
// Nothing heard for this long: the connection is dead (a half-open socket after a network switch)
const SILENCE_LIMIT_MS = 15000;

// Murmur drops these messages without telling the client when they come too fast
// (leaky bucket, defaults messageburst=5 and messagelimit=1/s). Its bucket restarts its timer
// on every limited message and only leaks whole seconds, discarding the rest; the client
// mirrors exactly that and queues instead of losing messages. The margin absorbs network jitter.
const RATE_BURST = 5;
const RATE_LEAK_MS = 1000;
const RATE_MARGIN_MS = 250;
const RATE_LIMITED = new Set<MessageName>(['TextMessage', 'ChannelState', 'ACL', 'Version']);
// File pieces (bulk chat messages) use the bucket only up to here, so two of the user's own
// messages always go out at once
const BULK_CAP = RATE_BURST - 2;
// A bulk message is written in slices this often (see BulkPace); a late timer writes what it
// owes, at most this much time's worth at once
const BULK_TICK_MS = 10;
const BULK_CATCH_UP_MS = 250;
// Pings this soon after a bulk message may still have some of it ahead
const BULK_SETTLE_MS = 1000;

// UTF-8 bytes of a string, without encoding it
function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n++;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

const sameBytes = (a: Uint8Array, b: Uint8Array | null) =>
  !!b && a.length === b.length && a.every((v, i) => v === b[i]);

export interface Channel {
  id: number;
  parent: number | null;
  name: string;
  description: string;
  descriptionHash: Uint8Array | null;
  position: number;
  temporary: boolean;
  links: Set<number>;
  maxUsers: number;
  canEnter: boolean;
}

export interface User {
  session: number;
  name: string;
  userId: number | null;
  channelId: number;
  mute: boolean;
  deaf: boolean;
  suppress: boolean;
  selfMute: boolean;
  selfDeaf: boolean;
  prioritySpeaker: boolean;
  recording: boolean;
  comment: string;
  commentHash: Uint8Array | null;
  chosenName: string;  // published in the comment, see display-name.ts
  displayName: string; // what to show instead of name; empty when name is right
  texture: Uint8Array | null;
  textureHash: Uint8Array | null;
  hash: string;
  // Channels listened to without being in them; replaced on every change, so copies of a user can share it
  listening: ReadonlySet<number>;
}

export interface TextMessage {
  actor: number | null;
  sessions: number[];
  channels: number[];
  trees: number[];
  html: string;
  time: number;
}

export interface ServerConfig {
  allowHtml: boolean;
  messageLength: number;
  imageMessageLength: number;
  maxUsers: number;
  recordingAllowed: boolean;
}

export interface Denial {
  type: number;
  permission: number;
  reason: string;
  channelId: number | null;
  session: number | null;
  name: string;
}

const NO_USER_ID = 0xffffffff;

// ACL permission bits, as used in PermissionDenied.permission
export const PERMISSIONS: Record<number, string> = {
  0x1: 'Write ACL', 0x2: 'Traverse', 0x4: 'Enter', 0x8: 'Speak', 0x10: 'Mute/Deafen', 0x20: 'Move',
  0x40: 'Make channel', 0x80: 'Link channel', 0x100: 'Whisper', 0x200: 'Text message',
  0x400: 'Make temporary channel', 0x800: 'Listen', 0x10000: 'Kick', 0x20000: 'Ban',
  0x40000: 'Register', 0x80000: 'Register self', 0x100000: 'Reset user content'
};

// The words for a PermissionDenied message; the UI passes them in its own language
export interface DenialText {
  other: () => string;
  permission: (permission: number, channel: string | undefined) => string;
  superUser: () => string;
  channelName: () => string;
  tooLong: () => string;
  temporary: () => string;
  certificate: () => string;
  userName: (name: string) => string;
  full: () => string;
  nesting: () => string;
  limit: () => string;
}

const englishDenial: DenialText = {
  other: () => 'Denied by the server',
  permission: (bit, channel) => `You do not have permission for ${PERMISSIONS[bit] ?? 'this action'}${channel ? ` in ${channel}` : ''}`,
  superUser: () => 'The SuperUser cannot be modified',
  channelName: () => 'Invalid channel name',
  tooLong: () => 'Message too long for this server',
  temporary: () => 'Not allowed in a temporary channel',
  certificate: () => 'This needs a registered certificate',
  userName: name => `Invalid user name${name ? `: ${name}` : ''}`,
  full: () => 'The channel is full',
  nesting: () => 'Channels are nested too deeply',
  limit: () => 'The server has reached its channel limit'
};

// Human-readable text for a PermissionDenied message
export function describeDenial(d: Denial, channelName?: string, text: DenialText = englishDenial): string {
  switch (d.type) {
    case 0: return d.reason || text.other();
    case 1: return text.permission(d.permission, channelName);
    case 2: return text.superUser();
    case 3: return text.channelName();
    case 4: return text.tooLong();
    case 6: return text.temporary();
    case 7: return text.certificate();
    case 8: return text.userName(d.name);
    case 9: return text.full();
    case 10: return text.nesting();
    case 11: return text.limit();
    default: return d.reason || text.other();
  }
}

// ACL permission bits (ChanACL::Perm)
export const PERM = {
  Write: 0x1, Traverse: 0x2, Enter: 0x4, Speak: 0x8, MuteDeafen: 0x10, Move: 0x20,
  MakeChannel: 0x40, LinkChannel: 0x80, Whisper: 0x100, TextMessage: 0x200, MakeTempChannel: 0x400,
  Listen: 0x800, Kick: 0x10000, Ban: 0x20000, Register: 0x40000, SelfRegister: 0x80000, ResetUserContent: 0x100000
} as const;

export interface AclGroup {
  name: string;
  inherited: boolean;     // exists because a parent defines it (and made it inheritable)
  inherit: boolean;       // members of the parent's group count here too
  inheritable: boolean;   // subchannels may inherit this group
  add: number[];          // user ids added here
  remove: number[];       // user ids removed here
  inheritedMembers: number[];
}

export interface AclEntry {
  applyHere: boolean;
  applySubs: boolean;
  inherited: boolean;     // defined on a parent channel, read-only here
  userId: number | null;
  group: string | null;
  grant: number;
  deny: number;
}

export interface ChannelAcl {
  channelId: number;
  inheritAcls: boolean;
  groups: AclGroup[];
  acls: AclEntry[];
}

export interface ConnectOptions {
  username: string;
  password?: string;
  tokens?: string[];
  os?: string;
  osVersion?: string;
}

type ClientEvents = {
  synced: () => void;
  channel: (ch: Channel) => void;
  channelRemove: (id: number) => void;
  user: (user: User, changed: string[], actor: number | null, isNew: boolean) => void;
  userRemove: (user: User, actor: number | null, reason: string, ban: boolean) => void;
  text: (msg: TextMessage) => void;
  pluginData: (sender: number, dataId: string, data: Uint8Array) => void;
  permissionDenied: (msg: Denial) => void;
  reject: (type: number, reason: string) => void;
  voice: (packet: Uint8Array) => void;
  userStats: (stats: any) => void;
  udp: (ok: boolean, rtt: number) => void;
  acl: (acl: ChannelAcl) => void;
  userNames: (names: Map<number, string>) => void;
  userList: (users: RegisteredUser[]) => void;
  banList: (bans: Ban[]) => void;
  permissions: (channelId: number | null, bits: number) => void;
  ping: (rttMs: number) => void;
  close: (reason: string) => void;
  message: (name: MessageName, msg: any) => void;
};

function setListening(user: User, add: number[], remove: number[]): boolean {
  const next = new Set(user.listening);
  for (const id of add) next.add(id);
  for (const id of remove) next.delete(id);
  if (next.size === user.listening.size && [...next].every(id => user.listening.has(id))) return false;
  user.listening = next;
  return true;
}

export class MumbleClient extends Emitter<ClientEvents> {
  readonly channels = new Map<number, Channel>();
  readonly users = new Map<number, User>();
  // Our effective permissions per channel (PermissionQuery); cleared when the server flushes
  readonly permissions = new Map<number, number>();
  // Registered user names by id, learned from QueryUsers
  readonly registeredNames = new Map<number, string>();
  // When registered people left while we were connected, which last_seen does not say
  private readonly leftAt = new Map<number, number>();
  session: number | null = null;
  synced = false;
  welcomeText = '';
  maxBandwidth = 0;
  serverVersion = '';
  // Numeric server version (major << 16 | minor << 8 | patch), 0 until known
  serverVersionNum = 0;
  // Voice goes over encrypted UDP while the server answers our UDP pings, otherwise over TCP
  udpOk = false;
  udpRtt = 0;
  // Force the TCP tunnel even when UDP would work (for networks that mangle UDP)
  private tcpOnly = false;
  private udpKeys: [Uint8Array, Uint8Array, Uint8Array] | null = null;  // came while TCP only was on
  get forceTcp(): boolean { return this.tcpOnly; }
  set forceTcp(on: boolean) {
    this.tcpOnly = on;
    if (on || !this.udpKeys || this.closed) return;
    this.transport?.udp?.setup(...this.udpKeys, this.protobufVoice);
    this.udpKeys = null;
  }
  rtt = 0;
  readonly link = new LinkMeter();
  // What we report to the server, which shows it to others as our ping
  private tcpPings = new PingAverage();
  private udpPings = new PingAverage();
  config: ServerConfig = { allowHtml: true, messageLength: 5000, imageMessageLength: 131072, maxUsers: 0, recordingAllowed: true };

  private transport: Transport | null = null;
  private reader = new FrameReader();
  private stopPings: (() => void) | null = null;
  private closed = false;
  private lastTick = 0;
  private lastRx = 0;          // when anything last arrived from the server
  private bucket = 0;          // our estimate of the server's bucket level
  private lastLimited = 0;     // when the last rate-limited message was sent
  private queue: Uint8Array[] = [];
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  // Plugin data waiting for Murmur's plugin limit (see PluginPace); urgent ones first
  private plugins: { urgent: boolean; receivers: number[]; dataId: string; data: Uint8Array }[] = [];
  private pluginTimer: ReturnType<typeof setTimeout> | null = null;
  private pluginPace = new PluginPace();
  private bulkLast = 0;        // when the last bulk message was sent
  private pingWaiters: { at: number; resolve: () => void }[] = [];
  // The bulk message being written. Mumble frames cannot interleave, so whatever is sent
  // meanwhile waits in `held`. Pings are not held: one goes out fresh right after the bulk
  // message, timed from when it really leaves, and its round trip sets the pace.
  readonly pace = new BulkPace();
  private writing: { bytes: Uint8Array; off: number; rate: number; start: number; stop: () => void } | null = null;
  private held: Uint8Array[] = [];
  private probeDue = false;
  private bulkEnd = 0;         // when the last bulk message was written out
  private pingKinds = new Map<number, 'clean' | 'after'>();
  private afterBulk = { bytes: 0, rate: 0 };

  private codec: Codec;

  constructor(codec: Codec) {
    super();
    this.codec = codec;
  }

  get self(): User | null {
    return this.session == null ? null : this.users.get(this.session) ?? null;
  }

  connect(transport: Transport, opts: ConnectOptions): void {
    this.transport = transport;
    const udp = transport.udp;
    if (udp) {
      udp.onVoice = plain => { if (!this.closed) this.emit('voice', plain); };
      udp.onState = (ok, rtt) => {
        const changed = ok !== this.udpOk;
        this.udpOk = ok;
        this.udpRtt = rtt;
        if (ok) this.udpPings.add(rtt);   // called for every answer
        if (changed) this.emit('udp', ok, rtt);
      };
      // Ask the server for a fresh nonce (an empty CryptSetup)
      udp.onResync = () => this.send('CryptSetup', {});
    }
    this.lastRx = this.lastTick = Date.now();
    transport.onData = chunk => {
      this.lastRx = Date.now();
      try {
        this.reader.push(chunk, (id, body) => this.handleFrame(id, body));
      } catch (e) {
        this.disconnect(`Protocol error: ${(e as Error).message}`);
      }
    };
    transport.onClose = reason => this.handleClose(reason);

    const { major, minor, patch } = VERSION;
    this.send('Version', {
      version_v1: (major << 16) | (minor << 8) | patch,
      version_v2: major * 2 ** 48 + minor * 2 ** 32 + patch * 2 ** 16,
      release: CLIENT_RELEASE,
      os: opts.os ?? 'unknown',
      os_version: opts.osVersion ?? ''
    });
    this.send('Authenticate', {
      username: opts.username,
      password: opts.password ?? '',
      tokens: opts.tokens ?? [],
      opus: true,
      client_type: 0
    });
    this.stopPings = MumbleClient.every(PING_INTERVAL_MS, () => this.keepAlive());
  }

  disconnect(reason = 'Disconnected'): void {
    this.transport?.close();
    this.handleClose(reason);
  }

  send(name: MessageName, payload: Record<string, unknown>): void {
    if (!this.transport || this.closed) return;
    const bytes = this.codec.encode(name, payload);
    // Only changes to our own user state count against the bucket
    const ownState = name === 'UserState' && (payload.session == null || payload.session === this.session);
    if (RATE_LIMITED.has(name) || ownState) this.sendPaced(bytes);
    else this.write(bytes);
  }

  private write(bytes: Uint8Array): void {
    if (this.writing) this.held.push(bytes);
    else this.transport?.send(bytes);
  }

  // Messages still waiting for the rate limit
  get queued(): number {
    return this.queue.length;
  }

  // Bucket level the server will compute when the next message arrives now
  private levelAt(now: number): number {
    const leaked = Math.floor(Math.max(0, now - this.lastLimited - RATE_MARGIN_MS) / RATE_LEAK_MS);
    return Math.max(0, this.bucket - leaked);
  }

  private sendPaced(bytes: Uint8Array): void {
    this.queue.push(bytes);
    this.drain();
  }

  private drain(): void {
    // Runs again when the bulk message is out, which the bucket estimate counts from
    if (this.queueTimer || this.closed || this.writing) return;
    while (this.queue.length) {
      const now = Date.now();
      const level = this.levelAt(now);
      if (level + 1 > RATE_BURST) break;
      this.bucket = level + 1;
      this.lastLimited = now;
      this.write(this.queue.shift()!);
    }
    if (this.queue.length) {
      // A full bucket leaks one message once a whole second (plus margin) has passed
      const wait = this.lastLimited + RATE_LEAK_MS + RATE_MARGIN_MS - Date.now() + 5;
      this.queueTimer = setTimeout(() => { this.queueTimer = null; this.drain(); }, Math.max(5, wait));
    }
  }

  // How long until a bulk message may go out without delaying the user's own (0: now). Never
  // while their messages wait. Bulk goes in runs that start from an empty bucket: Murmur throws
  // away the part of a second that has not leaked each time a message arrives, so a steady
  // one-by-one pace would lose most of a second every time. The server counts a message when
  // its last byte arrives, so a paced one (see BulkPace) may start as early as writing it takes.
  bulkWait(html = '', now = Date.now()): number {
    if (this.queue.length) return RATE_LEAK_MS;
    if (this.writing) return Math.max(BULK_TICK_MS, Math.ceil(this.writeLeft()));
    const arrive = now + utf8Length(html) / this.pace.rate * 1000;
    const level = this.levelAt(arrive);
    // A run only pays while pieces arrive close together; one that takes long to write loses
    // less waiting for a whole second to leak
    const inRun = this.bulkLast === this.lastLimited && arrive - this.lastLimited < RATE_MARGIN_MS;
    if (level === 0 || (inRun && level < BULK_CAP)) return 0;
    return Math.max(5, this.lastLimited + level * RATE_LEAK_MS + RATE_MARGIN_MS - arrive + 5);
  }

  // A chat message that waits for room instead of queueing (see bulkWait). false: not now.
  sendBulk(target: { users: number[] }, html: string): boolean {
    if (!this.transport || this.closed || this.bulkWait(html) !== 0) return false;
    const bytes = this.codec.encode('TextMessage', { session: target.users, channel_id: [], tree_id: [], message: html });
    const now = Date.now();
    const rate = this.pace.rate;
    // Counted from when it will have arrived; writeSome puts in the real time
    const arrive = now + bytes.length / rate * 1000;
    this.bucket = this.levelAt(arrive) + 1;
    this.lastLimited = this.bulkLast = arrive;
    const w = { bytes, off: 0, rate, start: now, stop: () => {} };
    this.writing = w;
    w.stop = MumbleClient.every(BULK_TICK_MS, () => this.writeSome(w));
    return true;
  }

  // Milliseconds until the bulk message being written is out
  private writeLeft(): number {
    const w = this.writing;
    return w ? (w.bytes.length - w.off) / w.rate * 1000 : 0;
  }

  private writeSome(w: NonNullable<MumbleClient['writing']>): void {
    if (this.writing !== w) return;
    if (this.closed || !this.transport) { w.stop(); return; }
    // Counted from the start, so it is never out sooner than bulkWait expected
    const due = Math.floor(w.rate * (Date.now() - w.start) / 1000);
    const end = Math.min(w.bytes.length, due, w.off + Math.ceil(w.rate * BULK_CATCH_UP_MS / 1000));
    if (end <= w.off) return;
    // A copy: a view would carry the whole buffer through IPC each time
    this.transport.send(w.bytes.slice(w.off, end));
    w.off = end;
    if (w.off < w.bytes.length) return;
    w.stop();
    this.writing = null;
    this.lastLimited = this.bulkLast = this.bulkEnd = Date.now();
    this.afterBulk = { bytes: w.bytes.length, rate: w.rate };
    // The measuring ping goes first, so only the bulk message is ahead of it
    this.ping('after');
    for (const b of this.held.splice(0)) this.transport.send(b);
    if (this.probeDue) { this.probeDue = false; this.probe(); }
    this.drain();
    this.drainPlugins();
  }

  // Resolves once the server has read everything sent before (a ping and its answer), so a
  // large transfer on a slow connection waits instead of piling up in front of everything else
  flushed(): Promise<void> {
    if (!this.transport || this.closed) return Promise.resolve();
    return new Promise(resolve => {
      this.pingWaiters.push({ at: Date.now(), resolve });
      this.ping();
    });
  }

  // ─── Actions ───────────────────────────────────────────────────────────────

  sendText(target: { channels?: number[]; users?: number[]; trees?: number[] }, html: string): void {
    this.send('TextMessage', {
      session: target.users ?? [],
      channel_id: target.channels ?? [],
      tree_id: target.trees ?? [],
      message: html
    });
  }

  joinChannel(channelId: number): void {
    if (this.session == null) return;
    this.send('UserState', { session: this.session, channel_id: channelId });
  }

  // Replaces our access tokens (channel passwords); the server answers with new can_enter states
  setTokens(tokens: string[]): void {
    this.send('Authenticate', { tokens });
  }

  setSelfMute(mute: boolean): void {
    // Unmuting also undeafens, matching the desktop client
    this.send('UserState', mute ? { self_mute: true } : { self_mute: false, self_deaf: false });
  }

  setSelfDeaf(deaf: boolean): void {
    // Deafening implies muting
    this.send('UserState', deaf ? { self_mute: true, self_deaf: true } : { self_deaf: false });
  }

  setComment(comment: string): void {
    if (this.session == null) return;
    this.send('UserState', { session: this.session, comment });
  }

  // The picture others see next to your name (an image file's bytes; empty removes it)
  setTexture(texture: Uint8Array): void {
    if (this.session == null) return;
    this.send('UserState', { session: this.session, texture });
  }

  kick(session: number, reason: string, ban = false): void {
    this.send('UserRemove', { session, reason, ban });
  }

  // Server-side (admin) state of another user
  /** Seen only by the server and programs with access to its Ice interface, never by other users. */
  setPluginIdentity(identity: string): void {
    this.send('UserState', { session: this.session, plugin_identity: identity });
  }

  setUserState(session: number, state: { mute?: boolean; deaf?: boolean; suppress?: boolean; priority_speaker?: boolean; channel_id?: number; comment?: string; texture?: Uint8Array }): void {
    this.send('UserState', { session, ...state });
  }

  // ─── Channel management ────────────────────────────────────────────────────

  requestPermissions(channelId: number): void {
    this.send('PermissionQuery', { channel_id: channelId });
  }

  can(channelId: number, bit: number): boolean | null {
    // The server never sends SuperUser (user id 0) its permissions: it may do everything
    if (this.self?.userId === 0) return true;
    const p = this.permissions.get(channelId);
    // Write on a channel implies the other channel permissions
    return p == null ? null : (p & (bit | PERM.Write)) !== 0;
  }

  createChannel(parent: number, name: string, opts: { temporary?: boolean; description?: string; position?: number; maxUsers?: number } = {}): void {
    this.send('ChannelState', {
      parent, name,
      temporary: !!opts.temporary,
      ...(opts.description ? { description: opts.description } : {}),
      ...(opts.position ? { position: opts.position } : {}),
      ...(opts.maxUsers ? { max_users: opts.maxUsers } : {})
    });
  }

  updateChannel(channelId: number, fields: { name?: string; description?: string; position?: number; maxUsers?: number; parent?: number }): void {
    const msg: Record<string, unknown> = { channel_id: channelId };
    if (fields.name != null) msg.name = fields.name;
    if (fields.description != null) msg.description = fields.description;
    if (fields.position != null) msg.position = fields.position;
    if (fields.maxUsers != null) msg.max_users = fields.maxUsers;
    if (fields.parent != null) msg.parent = fields.parent;
    this.send('ChannelState', msg);
  }

  removeChannel(channelId: number): void {
    this.send('ChannelRemove', { channel_id: channelId });
  }

  setLinks(channelId: number, add: number[], remove: number[]): void {
    this.send('ChannelState', { channel_id: channelId, links_add: add, links_remove: remove });
  }

  queryAcl(channelId: number): void {
    this.send('ACL', { channel_id: channelId, query: true });
  }

  // Sends the channel's own rules and groups; inherited ones stay with their channel
  saveAcl(acl: ChannelAcl): void {
    this.send('ACL', {
      channel_id: acl.channelId,
      inherit_acls: acl.inheritAcls,
      groups: acl.groups
        // Same rule as the desktop client: skip groups that only exist by inheritance
        .filter(g => !(g.inherited && g.inherit && g.inheritable && !g.add.length && !g.remove.length))
        .map(g => ({ name: g.name, inherit: g.inherit, inheritable: g.inheritable, add: g.add, remove: g.remove })),
      acls: acl.acls.filter(a => !a.inherited).map(a => ({
        apply_here: a.applyHere, apply_subs: a.applySubs,
        ...(a.userId != null ? { user_id: a.userId } : { group: a.group ?? 'all' }),
        grant: a.grant, deny: a.deny
      }))
    });
  }

  // Resolves registered user ids to names and names to ids
  queryUsers(q: { ids?: number[]; names?: string[] }): void {
    this.send('QueryUsers', { ids: q.ids ?? [], names: q.names ?? [] });
  }

  // Every registered user; the server answers people who may register others
  queryUserList(): void {
    this.send('UserList', {});
  }

  // Deletes a registration: a UserList entry without a name (needs Register on root). Murmur also
  // drops the id from every group and rule, and hands it to the next person who registers.
  removeRegistration(id: number): void {
    this.removeRegistrations([id]);
  }

  // Several go in one message, which Murmur neither limits nor answers (measured on 1.5.915)
  removeRegistrations(ids: number[]): void {
    for (const id of ids) this.registeredNames.delete(id);
    this.send('UserList', { users: ids.map(id => ({ user_id: id })) });
  }

  // Gives a registration another account name (needs Register on root). Never without a name, which
  // would delete it. False when nothing was sent. The server answers only a name it does not allow;
  // see Session.renameRegistration for one that is taken.
  renameRegistration(id: number, name: string): boolean {
    const wanted = name.trim();
    if (!wanted) return false;
    this.send('UserList', { users: [{ user_id: id, name: wanted }] });
    return true;
  }

  // The server's bans, for people with Ban on root
  queryBans(): void {
    this.send('BanList', { query: true });
  }

  // Replaces the server's whole list. Only changeBans (bans.ts) may call it: anything missing here is lifted.
  saveBans(bans: Ban[]): void {
    this.send('BanList', { bans: bans.map(banToWire), query: false });
  }

  // Connection details of a user; the server decides how much we may see
  requestUserStats(session: number, statsOnly = false): void {
    this.send('UserStats', { session, stats_only: statsOnly });
  }

  // Fetch comments/descriptions/textures that the server only announced by hash.
  requestBlob(req: { textures?: number[]; comments?: number[]; descriptions?: number[] }): void {
    this.send('RequestBlob', {
      session_texture: req.textures ?? [],
      session_comment: req.comments ?? [],
      channel_description: req.descriptions ?? []
    });
  }

  // Queued under the server's limit instead of being dropped by it. Urgent: someone is waiting
  // for it to set up a connection, so it goes before chat history, file requests and reactions.
  sendPluginData(receivers: number[], dataId: string, data: Uint8Array, urgent = false): void {
    if (this.session == null || !receivers.length || !this.transport || this.closed) return;
    const item = { urgent, receivers, dataId, data };
    const at = urgent ? this.plugins.findIndex(p => !p.urgent) : -1;
    if (at < 0) this.plugins.push(item);
    else this.plugins.splice(at, 0, item);
    this.drainPlugins();
  }

  // Plugin data waiting for the server's limit
  get pluginsQueued(): number {
    return this.plugins.length;
  }

  private drainPlugins(): void {
    // Messages held behind a bulk message would arrive together, closer than counted
    if (this.pluginTimer || this.closed || this.writing) return;
    const now = Date.now();
    while (this.plugins.length && this.pluginPace.room(now) > 0) {
      const p = this.plugins.shift()!;
      // Some may have left while it waited
      const receivers = p.receivers.filter(id => this.users.has(id));
      if (!receivers.length) continue;
      this.pluginPace.sent(now);
      this.send('PluginDataTransmission', { senderSession: this.session, receiverSessions: receivers, data: p.data, dataID: p.dataId });
    }
    if (!this.plugins.length) return;
    const wait = this.pluginPace.wait(now, this.plugins.length);
    this.pluginTimer = setTimeout(() => { this.pluginTimer = null; this.drainPlugins(); }, Math.max(5, wait + 5));
  }

  // Voice over UDP when it works, else through the TCP tunnel
  sendVoice(packet: Uint8Array): void {
    if (this.udpOk && !this.forceTcp && this.transport?.udp) this.transport.udp.send(packet);
    else this.sendVoiceTunnel(packet);
  }

  // Voice over TCP: the UDPTunnel body is the raw voice packet, not a protobuf message
  sendVoiceTunnel(packet: Uint8Array): void {
    if (!this.transport || this.closed) return;
    this.write(frame(1, packet));
  }

  // 1.5+ servers talk to 1.5+ clients in the protobuf voice format
  get protobufVoice(): boolean {
    return this.serverVersionNum >= 0x010500;
  }

  // Registers a user (ourselves or, with the Register permission, someone else) on the server
  register(session: number): void {
    this.send('UserState', { session, user_id: 0 });
  }

  // ─── Incoming ──────────────────────────────────────────────────────────────

  // Asks now and gives the server a short time to answer; used when the page comes back or the
  // network returns, where a half-open socket would otherwise look fine for a long while.
  probe(): void {
    if (this.closed || !this.transport) return;
    // Its ping could not leave before the bulk message is out
    if (this.writing) { this.probeDue = true; return; }
    const asked = Date.now();
    this.ping();
    setTimeout(() => {
      if (!this.closed && this.lastRx < asked) this.disconnect('Connection lost');
    }, 4000);
  }

  // The keepalive timer. Replaced in the browser build by one in a worker, since browsers slow
  // page timers in hidden tabs below what Murmur needs (it drops a client after 30 s of silence).
  static every = (ms: number, fn: () => void): (() => void) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  };

  private keepAlive(): void {
    const at = Date.now();
    const gap = at - this.lastTick;
    this.lastTick = at;
    // Only silence while the timer ran on time counts: after the page was paused, or for ticks
    // that queued up meanwhile, the answer may simply not have been read yet
    // While a bulk message is written our pings wait, so the server has nothing to answer
    const quiet = this.writing ? 0 : at - Math.max(this.lastRx, this.bulkEnd);
    if (this.synced && quiet > SILENCE_LIMIT_MS && gap > PING_INTERVAL_MS / 2 && gap < 2 * PING_INTERVAL_MS) {
      this.disconnect('Connection timed out');
      return;
    }
    this.ping();
  }

  private ping(kind?: 'after'): void {
    if (this.writing) return;
    let at = Date.now();
    // Timestamps name the ping in its answer
    while (this.pingKinds.has(at)) at++;
    if (kind || at - this.bulkEnd > BULK_SETTLE_MS) this.pingKinds.set(at, kind ?? 'clean');
    this.link.sent(at);
    const tcp = this.tcpPings, udp = this.udpPings;
    this.send('Ping', {
      timestamp: at,
      tcp_packets: tcp.count, tcp_ping_avg: tcp.mean, tcp_ping_var: tcp.variance,
      udp_packets: udp.count, udp_ping_avg: udp.mean, udp_ping_var: udp.variance
    });
  }

  private handleClose(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.stopPings?.();
    if (this.queueTimer) clearTimeout(this.queueTimer);
    if (this.pluginTimer) clearTimeout(this.pluginTimer);
    this.stopPings = null;
    this.queueTimer = null;
    this.queue = [];
    this.pluginTimer = null;
    this.plugins = [];
    this.writing?.stop();
    this.writing = null;
    this.held = [];
    for (const w of this.pingWaiters.splice(0)) w.resolve();
    this.emit('close', reason);
  }

  private handleFrame(typeId: number, body: Uint8Array): void {
    // UDPTunnel carries a raw voice packet, not a protobuf message
    if (typeId === 1) {
      this.emit('voice', body.slice());
      return;
    }
    const decoded = this.codec.decode(typeId, body);
    if (!decoded) return;
    const { name, msg } = decoded;

    switch (name) {
      case 'Version':
        this.serverVersion = msg.release ?? '';
        if (msg.version_v2) {
          const v = Number(msg.version_v2);
          this.serverVersionNum = (Math.floor(v / 2 ** 48) << 16) | ((Math.floor(v / 2 ** 32) & 0xffff) << 8) | (Math.floor(v / 2 ** 16) & 0xffff);
        } else if (msg.version_v1) {
          this.serverVersionNum = msg.version_v1;
        }
        break;
      case 'Ping':
        if (msg.timestamp) {
          const at = Number(msg.timestamp);
          this.rtt = Date.now() - at;
          this.link.answered(this.rtt, at);
          const kind = this.pingKinds.get(at);
          this.pingKinds.delete(at);
          // Pings behind a bulk message measure our own upload, so they are not reported
          if (kind === 'clean') {
            this.pace.idle(this.rtt);
            this.tcpPings.add(this.rtt);
          }
          else if (kind === 'after') this.pace.after(this.rtt, this.afterBulk.bytes, this.afterBulk.rate);
          this.emit('ping', this.rtt);
          if (this.pingWaiters.length) {
            const done = this.pingWaiters.filter(w => w.at <= at);
            this.pingWaiters = this.pingWaiters.filter(w => w.at > at);
            for (const w of done) w.resolve();
          }
        }
        break;
      case 'Reject':
        this.emit('reject', msg.type ?? 0, msg.reason ?? 'Rejected');
        this.disconnect(msg.reason || 'Connection rejected');
        break;
      case 'ServerSync':
        this.session = msg.session;
        this.maxBandwidth = msg.max_bandwidth ?? 0;
        this.welcomeText = msg.welcome_text ?? '';
        if (msg.permissions != null) this.permissions.set(0, Number(msg.permissions));
        this.synced = true;
        labelNames(this.users.values());
        this.ping();
        this.emit('synced');
        break;
      case 'ServerConfig':
        if (msg.allow_html != null) this.config.allowHtml = msg.allow_html;
        if (msg.message_length != null) this.config.messageLength = msg.message_length;
        if (msg.image_message_length != null) this.config.imageMessageLength = msg.image_message_length;
        if (msg.max_users != null) this.config.maxUsers = msg.max_users;
        if (msg.recording_allowed != null) this.config.recordingAllowed = msg.recording_allowed;
        break;
      case 'ChannelState':
        this.applyChannelState(msg);
        break;
      case 'ChannelRemove':
        this.channels.delete(msg.channel_id);
        for (const ch of this.channels.values()) ch.links.delete(msg.channel_id);
        // The server does not say that they stopped, and the next new channel can get this id
        for (const u of this.users.values()) setListening(u, [], [msg.channel_id]);
        this.emit('channelRemove', msg.channel_id);
        break;
      case 'UserState':
        this.applyUserState(msg);
        break;
      case 'UserRemove': {
        const user = this.users.get(msg.session);
        if (user) {
          this.users.delete(msg.session);
          if (user.userId != null) this.leftAt.set(user.userId, Date.now());
          labelNames(this.users.values());
          this.emit('userRemove', user, msg.actor ?? null, msg.reason ?? '', !!msg.ban);
        }
        break;
      }
      case 'TextMessage':
        this.emit('text', {
          actor: msg.actor ?? null,
          sessions: msg.session ?? [],
          channels: msg.channel_id ?? [],
          trees: msg.tree_id ?? [],
          html: msg.message ?? '',
          time: Date.now()
        });
        break;
      case 'PermissionDenied':
        this.emit('permissionDenied', {
          type: msg.type ?? 0,
          permission: msg.permission ?? 0,
          reason: msg.reason ?? '',
          channelId: msg.channel_id ?? null,
          session: msg.session ?? null,
          name: msg.name ?? ''
        });
        break;
      case 'UserStats':
        this.emit('userStats', msg);
        break;
      case 'CryptSetup': {
        const udp = this.transport?.udp;
        if (!udp) break;
        if (msg.key?.length && msg.client_nonce?.length && msg.server_nonce?.length) {
          if (this.forceTcp) this.udpKeys = [msg.key, msg.client_nonce, msg.server_nonce];
          else udp.setup(msg.key, msg.client_nonce, msg.server_nonce, this.protobufVoice);
        } else if (msg.server_nonce?.length) {
          udp.setServerNonce(msg.server_nonce);
        } else {
          // The server asks for our nonce to resync its side
          udp.clientNonce().then(n => { if (n) this.send('CryptSetup', { client_nonce: n }); });
        }
        break;
      }
      case 'ACL': {
        // proto2 defaults: missing booleans are true
        const t = (v: unknown) => v !== false;
        this.emit('acl', {
          channelId: msg.channel_id,
          inheritAcls: t(msg.inherit_acls),
          groups: (msg.groups ?? []).map((g: any) => ({
            name: g.name, inherited: t(g.inherited), inherit: t(g.inherit), inheritable: t(g.inheritable),
            add: g.add ?? [], remove: g.remove ?? [], inheritedMembers: g.inherited_members ?? []
          })),
          acls: (msg.acls ?? []).map((a: any) => ({
            applyHere: t(a.apply_here), applySubs: t(a.apply_subs), inherited: t(a.inherited),
            userId: a.user_id ?? null, group: a.user_id != null ? null : (a.group ?? 'all'),
            grant: a.grant ?? 0, deny: a.deny ?? 0
          }))
        });
        break;
      }
      case 'QueryUsers': {
        const ids: number[] = msg.ids ?? [], names: string[] = msg.names ?? [];
        ids.forEach((id, i) => { if (names[i]) this.registeredNames.set(id, names[i]); });
        this.emit('userNames', this.registeredNames);
        break;
      }
      case 'UserList': {
        const users: RegisteredUser[] = (msg.users ?? []).filter((u: any) => u.name)
          .map((u: any) => ({ id: u.user_id, name: u.name, lastSeen: Math.max(parseLastSeen(u.last_seen) ?? 0, this.leftAt.get(u.user_id) ?? 0) || null, lastChannel: u.last_channel ?? null }));
        for (const u of users) this.registeredNames.set(u.id, u.name);
        this.emit('userList', users);
        break;
      }
      case 'BanList':
        this.emit('banList', (msg.bans ?? []).map(banFromWire));
        break;
      case 'PermissionQuery':
        if (msg.flush) this.permissions.clear();
        if (msg.channel_id != null && msg.permissions != null) this.permissions.set(msg.channel_id, msg.permissions);
        this.emit('permissions', msg.channel_id ?? null, msg.permissions ?? 0);
        break;
      case 'PluginDataTransmission':
        if (msg.senderSession != null && msg.dataID) {
          this.emit('pluginData', msg.senderSession, msg.dataID, msg.data ?? new Uint8Array(0));
        }
        break;
    }
    this.emit('message', name, msg);
  }

  private applyChannelState(msg: any): void {
    const id: number = msg.channel_id;
    let ch = this.channels.get(id);
    if (!ch) {
      ch = {
        id, parent: null, name: '', description: '', descriptionHash: null, position: 0,
        temporary: false, links: new Set(), maxUsers: 0, canEnter: true
      };
      this.channels.set(id, ch);
    }
    if (msg.parent != null) ch.parent = msg.parent;
    if (msg.name != null) ch.name = msg.name;
    // Only a different hash makes the text we have stale
    if (msg.description_hash != null && msg.description == null && !sameBytes(msg.description_hash, ch.descriptionHash)) ch.description = '';
    if (msg.description != null) ch.description = msg.description;
    if (msg.description_hash != null) ch.descriptionHash = msg.description_hash;
    // An emptied description comes without a hash; the old one would mean text is still to fetch
    else if (msg.description === '') ch.descriptionHash = null;
    if (msg.position != null) ch.position = msg.position;
    if (msg.temporary != null) ch.temporary = msg.temporary;
    if (msg.max_users != null) ch.maxUsers = msg.max_users;
    if (msg.can_enter != null) ch.canEnter = msg.can_enter;
    // Links go both ways, but Murmur announces a change only on the channel it was made on
    const link = (other: number, on: boolean) => {
      if (other === id) return;
      if (on) { ch.links.add(other); this.channels.get(other)?.links.add(id); }
      else { ch.links.delete(other); this.channels.get(other)?.links.delete(id); }
    };
    if (msg.links?.length) {
      const next = new Set<number>(msg.links);
      for (const l of ch.links) if (!next.has(l)) link(l, false);
      for (const l of next) link(l, true);
    }
    for (const l of msg.links_add ?? []) link(l, true);
    for (const l of msg.links_remove ?? []) link(l, false);
    this.emit('channel', ch);
  }

  private applyUserState(msg: any): void {
    const session: number = msg.session ?? this.session;
    let user = this.users.get(session);
    const isNew = !user;
    if (!user) {
      user = {
        session, name: '', userId: null, channelId: 0, mute: false, deaf: false, suppress: false,
        selfMute: false, selfDeaf: false, prioritySpeaker: false, recording: false,
        comment: '', commentHash: null, chosenName: '', displayName: '', texture: null, textureHash: null, hash: '', listening: new Set()
      };
      this.users.set(session, user);
    }
    const fields: [string, keyof User][] = [
      ['name', 'name'], ['user_id', 'userId'], ['channel_id', 'channelId'], ['mute', 'mute'],
      ['deaf', 'deaf'], ['suppress', 'suppress'], ['self_mute', 'selfMute'], ['self_deaf', 'selfDeaf'],
      ['priority_speaker', 'prioritySpeaker'], ['recording', 'recording'], ['comment', 'comment'],
      ['comment_hash', 'commentHash'], ['texture', 'texture'], ['texture_hash', 'textureHash'], ['hash', 'hash']
    ];
    // Murmur announces a comment or picture sent again unchanged with the same hash. That keeps
    // what is held: the session fetches each hash once, so clearing it would lose it for good.
    const skip = new Set<string>();
    if (msg.comment_hash != null && msg.comment == null && user.comment && sameBytes(msg.comment_hash, user.commentHash)) skip.add('comment_hash');
    if (msg.texture_hash != null && msg.texture == null && user.texture && sameBytes(msg.texture_hash, user.textureHash)) skip.add('texture_hash');
    // A new hash without text means the text changed and must be fetched (RequestBlob)
    if (msg.comment_hash != null && msg.comment == null && !skip.has('comment_hash')) user.comment = '';
    if (msg.texture_hash != null && msg.texture == null && !skip.has('texture_hash')) user.texture = null;
    const registeredAs = user.userId;
    const changed: string[] = [];
    for (const [src, dst] of fields) {
      if (msg[src] != null && !skip.has(src)) {
        (user as any)[dst] = msg[src];
        changed.push(dst);
      }
    }
    if (setListening(user, msg.listening_channel_add ?? [], msg.listening_channel_remove ?? [])) changed.push('listening');
    // Someone connected whose registration was removed arrives as -1 in an unsigned field
    if (msg.user_id === NO_USER_ID) {
      if (registeredAs != null) this.registeredNames.delete(registeredAs);
      user.userId = null;
    }
    // An emptied comment comes without a hash; the old one would mean text is still to fetch
    if (msg.comment === '' && msg.comment_hash == null) user.commentHash = null;
    // Same for a removed picture
    if (msg.texture?.length === 0 && msg.texture_hash == null) user.textureHash = null;
    if (msg.comment != null) user.chosenName = parseDisplayName(msg.comment);
    if (this.synced && (isNew || msg.name != null || msg.comment != null)) labelNames(this.users.values());
    this.emit('user', user, changed, msg.actor ?? null, isNew);
  }
}
