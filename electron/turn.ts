// TURN (RFC 5766) on loopback for the desktop app's mumpeer lanes (mumpeer.ts): Chromium's WebRTC
// reaches a lane as a TURN server on 127.0.0.1 over TCP, with one allocation whose only peer is
// the other side of the lane. The public relay for browsers is the gateway's, in
// crates/platform/src/turn.rs.
import net from 'node:net';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const COOKIE = 0x2112a442;
const REALM = 'mumh5';

// Message types: request, with success (| 0x100) and error (| 0x110) answers
const BINDING = 0x0001, ALLOCATE = 0x0003, REFRESH = 0x0004, SEND = 0x0016, DATA = 0x0017, CREATE_PERMISSION = 0x0008, CHANNEL_BIND = 0x0009;
const A = {
  USERNAME: 0x0006, MESSAGE_INTEGRITY: 0x0008, ERROR_CODE: 0x0009, CHANNEL_NUMBER: 0x000c, LIFETIME: 0x000d, XOR_PEER_ADDRESS: 0x0012,
  DATA: 0x0013, REALM: 0x0014, NONCE: 0x0015, XOR_RELAYED_ADDRESS: 0x0016, REQUESTED_ADDRESS_FAMILY: 0x0017, REQUESTED_TRANSPORT: 0x0019,
  XOR_MAPPED_ADDRESS: 0x0020
};

const LIFETIME = 600;          // an allocation, unless refreshed
const PERMISSION = 300;        // a peer address may send for this long after CreatePermission
const CHANNEL = 600;
const NONCE_AGE = 3600;
export const CREDENTIAL_TTL = 12 * 3600;

const v4 = (address: string) => address.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');

function ipBytes(address: string): number[] | null {
  const a = v4(address);
  if (net.isIPv4(a)) return a.split('.').map(Number);
  if (!net.isIPv6(a)) return null;
  const [head, tail = ''] = a.split('%')[0].split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...new Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return groups.flatMap(g => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
}

// Address attribute value, masked with the cookie and (for IPv6) the transaction id
export function xorAddress(address: string, port: number, header: Uint8Array): Uint8Array | null {
  const bytes = ipBytes(address);
  if (!bytes) return null;
  const out = new Uint8Array(4 + bytes.length);
  out[1] = bytes.length === 4 ? 1 : 2;
  out[2] = (port >> 8) ^ 0x21;
  out[3] = (port & 255) ^ 0x12;
  for (let i = 0; i < bytes.length; i++) out[4 + i] = bytes[i] ^ header[4 + i];
  return out;
}

export function unxorAddress(value: Uint8Array, header: Uint8Array): { ip: string; port: number } | null {
  if (value.length !== 8 && value.length !== 20) return null;
  const port = ((value[2] ^ 0x21) << 8) | (value[3] ^ 0x12);
  const raw = [...value.subarray(4)].map((b, i) => b ^ header[4 + i]);
  if (raw.length === 4) return { ip: raw.join('.'), port };
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((raw[i] << 8) | raw[i + 1]).toString(16));
  return { ip: groups.join(':'), port };
}

interface Stun { type: number; header: Uint8Array; attrs: { type: number; value: Uint8Array; offset: number }[]; raw: Uint8Array }

export function parse(msg: Uint8Array): Stun | null {
  if (msg.length < 20) return null;
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  if (view.getUint32(4) !== COOKIE || view.getUint16(2) !== msg.length - 20) return null;
  const attrs: Stun['attrs'] = [];
  for (let at = 20; at + 4 <= msg.length;) {
    const type = view.getUint16(at), length = view.getUint16(at + 2);
    if (at + 4 + length > msg.length) return null;
    attrs.push({ type, value: msg.subarray(at + 4, at + 4 + length), offset: at });
    at += 4 + ((length + 3) & ~3);
  }
  return { type: view.getUint16(0), header: msg.subarray(0, 20), attrs, raw: msg };
}

// Builds a message; with a key it is signed (MESSAGE-INTEGRITY), which browsers check on answers
export function build(type: number, header: Uint8Array, attrs: [number, Uint8Array][], key?: Buffer): Uint8Array {
  const body = attrs.reduce((n, [, v]) => n + 4 + ((v.length + 3) & ~3), 0);
  const out = new Uint8Array(20 + body + (key ? 24 : 0));
  const view = new DataView(out.buffer);
  view.setUint16(0, type);
  out.set(header.subarray(4, 20), 4);
  let at = 20;
  for (const [t, v] of attrs) {
    view.setUint16(at, t);
    view.setUint16(at + 2, v.length);
    out.set(v, at + 4);
    at += 4 + ((v.length + 3) & ~3);
  }
  // The length field counts the integrity attribute while it is being computed
  view.setUint16(2, out.length - 20);
  if (key) {
    view.setUint16(at, A.MESSAGE_INTEGRITY);
    view.setUint16(at + 2, 20);
    out.set(createHmac('sha1', key).update(out.subarray(0, at)).digest(), at + 4);
  }
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);
const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const errorCode = (code: number, reason: string) => Uint8Array.from([0, 0, Math.floor(code / 100), code % 100, ...text(reason)]);

// The password that goes with a username, as handed out with the lane and checked here
export function turnCredential(secret: string, username: string): string {
  return createHmac('sha1', secret).update(username).digest('base64');
}

export interface TurnAddress { ip: string; port: number }

// The lane: its two virtual addresses and the transport that carries packets between them
export interface VirtualTurnPeer {
  local: TurnAddress;
  remote: TurnAddress;
  send(data: Uint8Array): void;
  receive(fn: (data: Uint8Array) => void): () => void;
}

interface Client { key: string; ip: string; port: number; send(bytes: Uint8Array): void; closed(): boolean }
interface Allocation {
  client: Client;
  permissions: Map<string, number>;
  channels: Map<number, { ip: string; port: number; expires: number }>;
  byPeer: Map<string, number>;
  expires: number;
  stop(): void;
}

// A TURN listener on 127.0.0.1 (TCP, any free port) whose one allocation reaches only `peer.remote`
export async function startLaneTurn(peer: VirtualTurnPeer, secret: string): Promise<{ port: number; close(): void }> {
  const allocations = new Map<string, Allocation>();
  let closed = false;
  const now = () => Math.floor(Date.now() / 1000);

  const nonce = () => { const t = String(now()); return `${t}-${createHmac('sha1', secret).update(`nonce:${t}`).digest('hex').slice(0, 24)}`; };
  const nonceValid = (n: string) => {
    const [t, mac] = n.split('-');
    return !!mac && now() - Number(t) < NONCE_AGE && mac === createHmac('sha1', secret).update(`nonce:${t}`).digest('hex').slice(0, 24);
  };

  function free(a: Allocation): void {
    if (allocations.get(a.client.key) === a) allocations.delete(a.client.key);
    a.stop();
  }
  const sweep = setInterval(() => { for (const a of allocations.values()) if (a.expires < now()) free(a); }, 15000);
  sweep.unref();

  // Checks the credentials of a request; answers with the right error and returns null otherwise
  function authenticate(m: Stun, client: Client): Buffer | null {
    const get = (t: number) => m.attrs.find(a => a.type === t);
    const fail = (code: number, reason: string) => {
      client.send(build(m.type | 0x110, m.header, [[A.ERROR_CODE, errorCode(code, reason)], [A.REALM, text(REALM)], [A.NONCE, text(nonce())]]));
      return null;
    };
    const integrity = get(A.MESSAGE_INTEGRITY);
    // The first request always comes without credentials; that is how a client learns the realm
    if (!integrity) return fail(401, 'Unauthorized');
    const username = get(A.USERNAME), n = get(A.NONCE);
    if (!username || !n || integrity.value.length !== 20) return fail(400, 'Bad Request');
    if (!nonceValid(new TextDecoder().decode(n.value))) return fail(438, 'Stale Nonce');
    const user = new TextDecoder().decode(username.value);
    // The username is the time the credential runs out
    if (!(Number(user.split(':')[0]) > now())) return fail(401, 'Unauthorized');
    const key = createHash('md5').update(`${user}:${REALM}:${turnCredential(secret, user)}`).digest();
    const signed = Uint8Array.from(m.raw.subarray(0, integrity.offset));
    new DataView(signed.buffer).setUint16(2, integrity.offset + 24 - 20);
    const expected = createHmac('sha1', key).update(signed).digest();
    if (!timingSafeEqual(expected, integrity.value)) return fail(401, 'Unauthorized');
    return key;
  }

  function toPeer(data: Uint8Array, ip: string, port: number): void {
    if (ip === peer.remote.ip && port === peer.remote.port) peer.send(data);
  }

  function fromPeer(a: Allocation, data: Uint8Array): void {
    const { ip, port } = peer.remote;
    if ((a.permissions.get(ip) ?? 0) < now()) return;
    const channel = a.byPeer.get(`${ip}:${port}`);
    if (channel != null && (a.channels.get(channel)?.expires ?? 0) >= now()) {
      const out = new Uint8Array(4 + data.length);
      new DataView(out.buffer).setUint16(0, channel);
      new DataView(out.buffer).setUint16(2, data.length);
      out.set(data, 4);
      return a.client.send(out);
    }
    const header = new Uint8Array(20);
    new DataView(header.buffer).setUint32(4, COOKIE);
    header.set(randomBytes(12), 8);
    const from = xorAddress(ip, port, header);
    if (from) a.client.send(build(DATA, header, [[A.XOR_PEER_ADDRESS, from], [A.DATA, data]]));
  }

  function handle(msg: Uint8Array, client: Client): void {
    // ChannelData: channel number, length, payload
    if (msg.length >= 4 && (msg[0] & 0xc0) === 0x40) {
      const a = allocations.get(client.key);
      const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
      const bound = a?.channels.get(view.getUint16(0));
      const length = view.getUint16(2);
      if (a && bound && bound.expires >= now() && 4 + length <= msg.length) toPeer(msg.subarray(4, 4 + length), bound.ip, bound.port);
      return;
    }
    const m = parse(msg);
    if (!m) return;
    if (m.type === BINDING) {
      const mapped = xorAddress(client.ip, client.port, m.header);
      if (mapped) client.send(build(BINDING | 0x100, m.header, [[A.XOR_MAPPED_ADDRESS, mapped]]));
      return;
    }
    const get = (t: number) => m.attrs.find(a => a.type === t);
    const existing = allocations.get(client.key);

    if (m.type === SEND) {
      const to = get(A.XOR_PEER_ADDRESS), data = get(A.DATA);
      const address = to && unxorAddress(to.value, m.header);
      if (existing && address && data && (existing.permissions.get(address.ip) ?? 0) >= now()) toPeer(data.value, address.ip, address.port);
      return;
    }
    if (![ALLOCATE, REFRESH, CREATE_PERMISSION, CHANNEL_BIND].includes(m.type)) return;
    const key = authenticate(m, client);
    if (!key) return;
    const ok = (attrs: [number, Uint8Array][] = []) => client.send(build(m.type | 0x100, m.header, attrs, key));
    const error = (code: number, reason: string) => client.send(build(m.type | 0x110, m.header, [[A.ERROR_CODE, errorCode(code, reason)]], key));

    if (m.type === ALLOCATE) {
      if (existing) return error(437, 'Allocation Mismatch');
      if (get(A.REQUESTED_TRANSPORT)?.value[0] !== 17) return error(442, 'Unsupported Transport Protocol');
      // One lane, one allocation
      if (allocations.size >= 1) return error(486, 'Allocation Quota Reached');
      // The lane's virtual addresses are IPv4
      if (get(A.REQUESTED_ADDRESS_FAMILY)?.value[0] === 2) return error(508, 'Insufficient Capacity');
      if (closed || client.closed()) return error(437, 'Allocation Mismatch');
      const a: Allocation = { client, permissions: new Map(), channels: new Map(), byPeer: new Map(), expires: now() + LIFETIME, stop: () => {} };
      a.stop = peer.receive(data => fromPeer(a, data));
      allocations.set(client.key, a);
      return ok([
        [A.XOR_RELAYED_ADDRESS, xorAddress(peer.local.ip, peer.local.port, m.header)!],
        [A.LIFETIME, u32(LIFETIME)],
        [A.XOR_MAPPED_ADDRESS, xorAddress(client.ip, client.port, m.header)!]
      ]);
    }
    if (!existing) return error(437, 'Allocation Mismatch');

    if (m.type === REFRESH) {
      const wanted = get(A.LIFETIME);
      const seconds = wanted ? Math.min(new DataView(wanted.value.buffer, wanted.value.byteOffset).getUint32(0), LIFETIME) : LIFETIME;
      if (seconds === 0) free(existing);
      else existing.expires = now() + seconds;
      return ok([[A.LIFETIME, u32(seconds)]]);
    }
    const peers = m.attrs.filter(a => a.type === A.XOR_PEER_ADDRESS).map(a => unxorAddress(a.value, m.header));
    if (!peers.length || peers.some(p => !p)) return error(400, 'Bad Request');
    // The other side of the lane is the only peer there is
    if (peers.some(p => p!.ip !== peer.remote.ip)) return error(403, 'Forbidden');

    if (m.type === CREATE_PERMISSION) {
      for (const p of peers) existing.permissions.set(p!.ip, now() + PERMISSION);
      return ok();
    }
    // ChannelBind
    const number = get(A.CHANNEL_NUMBER);
    const channel = number ? new DataView(number.value.buffer, number.value.byteOffset).getUint16(0) : 0;
    const to = peers[0]!;
    if (to.port !== peer.remote.port) return error(403, 'Forbidden');
    const peerKey = `${to.ip}:${to.port}`;
    if (channel < 0x4000 || channel > 0x7ffe) return error(400, 'Bad Request');
    const boundTo = existing.channels.get(channel), boundAs = existing.byPeer.get(peerKey);
    if ((boundTo && `${boundTo.ip}:${boundTo.port}` !== peerKey) || (boundAs != null && boundAs !== channel)) return error(400, 'Bad Request');
    existing.channels.set(channel, { ...to, expires: now() + CHANNEL });
    existing.byPeer.set(peerKey, channel);
    existing.permissions.set(to.ip, now() + PERMISSION);
    return ok();
  }

  // The messages one after another, each padded to 4 bytes
  const clients = new Set<net.Socket>();
  const tcp = net.createServer(socket => {
    clients.add(socket);
    const ip = v4(socket.remoteAddress ?? ''), remotePort = socket.remotePort ?? 0;
    const client: Client = {
      key: `tcp:${ip}:${remotePort}`, ip, port: remotePort,
      closed: () => socket.destroyed,
      send: bytes => {
        if (socket.destroyed) return;
        // A slow reader must not grow our memory; it loses packets instead, like on UDP
        if (socket.writableLength > 4 * 1024 * 1024) return;
        const padded = (bytes.length + 3) & ~3;
        socket.write(padded === bytes.length ? bytes : Buffer.concat([bytes, Buffer.alloc(padded - bytes.length)]));
      }
    };
    let pending: Buffer = Buffer.alloc(0);
    socket.setNoDelay(true);
    socket.setTimeout(LIFETIME * 1000, () => socket.destroy());
    socket.on('data', (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= 4) {
        const kind = pending[0] & 0xc0;
        if (kind !== 0x00 && kind !== 0x40) return socket.destroy();
        const length = (kind === 0x00 ? 20 : 4) + pending.readUInt16BE(2);
        const framed = (length + 3) & ~3;
        if (length > 65536) return socket.destroy();
        if (pending.length < framed) break;
        // A malformed attribute (a short LIFETIME, say) throws in DataView; it must not take
        // the main process down
        try { handle(Uint8Array.from(pending.subarray(0, length)), client); } catch { /* dropped */ }
        pending = pending.subarray(framed);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      clients.delete(socket);
      const a = allocations.get(client.key);
      if (a?.client === client) free(a);
    });
  });
  const port = await new Promise<number>((resolve, reject) => {
    tcp.once('error', reject);
    tcp.listen({ port: 0, host: '127.0.0.1' }, () => {
      tcp.removeAllListeners('error');
      tcp.on('error', () => {});
      resolve((tcp.address() as net.AddressInfo).port);
    });
  }).catch(err => { clearInterval(sweep); throw err; });

  return {
    port,
    close() {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      for (const a of [...allocations.values()]) free(a);
      for (const socket of clients) socket.destroy();
      tcp.close();
    }
  };
}
