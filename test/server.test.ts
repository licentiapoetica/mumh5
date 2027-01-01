// Integration test against a real Mumble server. Skipped unless MUMBLE_TEST_HOST is set, e.g.
// docker run -d -p 64739:64738 mumblevoip/mumble-server && MUMBLE_TEST_HOST=localhost:64739 npm test
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createCodec } from '../src/core/proto.ts';
import { MumbleClient, PERM, type ChannelAcl } from '../src/core/client.ts';
import { channelPassword, withPassword } from '../src/core/channel-password.ts';
import { parseAdmins, withAdmins } from '../src/core/admins.ts';
import { withDisplayName } from '../src/core/display-name.ts';
import { ROOT_ONLY, effectivePermissions, explain, setCell, type AccessLevel, type Person } from '../src/core/access.ts';
import { addKey, createRole, docFromRoles, forgetUser, parseRoles, prepareRoles, roleMembers, rolesFromAcl, roleTarget, setMember, withRoles } from '../src/core/roles.ts';
import { lastChannelName, lastChannelOf, removeSeveral, type RegisteredUser } from '../src/core/registered.ts';
import { banFromDraft, changeBans, draftOf, readBans, type Ban, type BanDraft } from '../src/core/bans.ts';
import type { Transport } from '../src/core/transport.ts';
import { openTls } from '../electron/tls-transport.ts';
import { generateIdentity } from '../electron/identity.ts';
import { encodeVoice, decodeVoice } from '../src/core/voice-packet.ts';
import { udpChannel } from '../electron/udp-voice.ts';
import { encodePoke, decodePoke } from '../src/core/poke.ts';
import { FILE, FILE_DATA_ID, FileAssembler, Sender, SourceWindow, windowSize, announce, takeFiles, encodeFileSignal, encode15, decode15, fromRanges, toRanges, parsePiece, pieceBytes, pieceCount, pieceForm, pieceMessage, pieceSize, pump, isPiece } from '../src/core/file-transfer.ts';

const target = process.env.MUMBLE_TEST_HOST;
const codec = createCodec();

function connectUdp(name: string): Promise<MumbleClient> {
  const [host, port] = target!.split(':');
  const id = generateIdentity(name);
  const client = new MumbleClient(codec);
  let udp: ReturnType<typeof udpChannel> | undefined;
  let conn: ReturnType<typeof openTls> | undefined;
  const transport: Transport = { onData: null, onClose: null, send: b => conn?.send(b), close: () => { udp?.close(); conn?.close(); } };
  return new Promise((resolve, reject) => {
    conn = openTls(host, Number(port || 64738), id.certPem, id.keyPem, {
      // UDP goes to the address the TLS connection actually reached
      onSecure: info => {
        udp = udpChannel(info.address, info.port);
        transport.udp = udp;
        client.connect(transport, { username: name, os: 'test' });
      },
      onData: c => transport.onData?.(c),
      onClose: r => { udp?.close(); transport.onClose?.(r); }
    });
    client.on('synced', () => resolve(client));
    client.on('close', reject);
  });
}

function connect(name: string, password = '', id = generateIdentity(name)): Promise<MumbleClient> {
  const [host, port] = target!.split(':');
  const client = new MumbleClient(codec);
  const transport: Transport = { onData: null, onClose: null, send: b => conn.send(b), close: () => conn.close() };
  const conn = openTls(host, Number(port || 64738), id.certPem, id.keyPem, {
    onSecure: () => {},
    onData: c => transport.onData?.(c),
    onClose: r => transport.onClose?.(r)
  });
  client.connect(transport, { username: name, password, os: 'test' });
  return new Promise((resolve, reject) => {
    client.on('synced', () => resolve(client));
    client.on('close', reject);
  });
}

const until = <T>(fn: (resolve: (v: T) => void) => void, ms = 5000) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    fn(v => { clearTimeout(t); resolve(v); });
  });

test('two clients sync, see each other, exchange text, and update state', { skip: !target }, async () => {
  const alice = await connect('alice' + Date.now() % 1000);
  const bob = await connect('bob' + Date.now() % 1000);
  try {
    assert.ok(alice.channels.has(0), 'root channel present');
    assert.ok(alice.session != null && bob.session != null);

    // Alice learns about Bob via UserState
    await until<void>(res => {
      if (alice.users.has(bob.session!)) return res();
      alice.on('user', u => { if (u.session === bob.session) res(); });
    });

    // Channel text message
    const got = until<string>(res => bob.on('text', m => res(m.html)));
    alice.sendText({ channels: [0] }, 'hi from <b>alice</b>');
    assert.equal(await got, 'hi from <b>alice</b>');

    // Self-mute propagates to other clients
    const muted = until<boolean>(res => bob.on('user', (u, changed) => {
      if (u.session === alice.session && changed.includes('selfMute')) res(u.selfMute);
    }));
    alice.setSelfMute(true);
    assert.equal(await muted, true);

    // Plugin data between clients (used for rich chat)
    const pd = until<string>(res => bob.on('pluginData', (s, id, data) => res(`${s}:${id}:${new TextDecoder().decode(data)}`)));
    alice.sendPluginData([bob.session!], 'mumh5', new TextEncoder().encode('{"t":"typing"}'));
    assert.equal(await pd, `${alice.session}:mumh5:{"t":"typing"}`);

    // Disconnect is seen as UserRemove
    const gone = until<number>(res => bob.on('userRemove', u => res(u.session)));
    const aliceSession = alice.session;
    alice.disconnect();
    assert.equal(await gone, aliceSession);
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

test('channel passwords: enforced by the server, tokens open them, operators are dangerous', { skip: !target || !process.env.MUMBLE_SUPERUSER_PASSWORD }, async () => {
  const su = await connect('SuperUser', process.env.MUMBLE_SUPERUSER_PASSWORD);
  const guest = await connect('pwguest' + Date.now() % 100000);
  const name = `pw-${Date.now()}`;
  const aclOf = (id: number) => {
    const got = until<ChannelAcl>(res => { const off = su.on('acl', a => { if (a.channelId === id) { off(); res(a); } }); });
    su.queryAcl(id);
    return got;
  };
  const canEnter = (id: number, want: boolean) => until<void>(res => {
    if (guest.channels.get(id)?.canEnter === want) return res();
    const off = guest.on('channel', c => { if (c.id === id && c.canEnter === want) { off(); res(); } });
  });
  let id: number | undefined;
  try {
    const made = until<number>(res => guest.on('channel', c => { if (c.name === name) res(c.id); }));
    su.createChannel(0, name);
    id = await made;
    su.saveAcl(withPassword(await aclOf(id), 'Open Sesame'));
    await canEnter(id, false);
    assert.equal(channelPassword(await aclOf(id)), 'Open Sesame');

    const denied = until<number>(res => guest.on('permissionDenied', d => res(d.permission)));
    guest.joinChannel(id);
    assert.equal(await denied, PERM.Enter);

    guest.setTokens(['wrong']);
    await guest.flushed();
    assert.equal(guest.channels.get(id)!.canEnter, false);

    // Tokens are compared without case, and work on a live connection
    guest.setTokens(['wrong', 'open sesame']);
    await canEnter(id, true);
    const moved = until<void>(res => guest.on('user', u => { if (u.session === guest.session && u.channelId === id) res(); }));
    guest.joinChannel(id);
    await moved;
    guest.joinChannel(0);
    guest.setTokens([]);
    await canEnter(id, false);

    // Why passwordProblem refuses these: "#!x" admits everyone who does not hold "x"
    su.saveAcl(withPassword(await aclOf(id), '!nothing'));
    await canEnter(id, true);

    su.saveAcl(withPassword(await aclOf(id), ''));
    await su.flushed();
    assert.equal(channelPassword(await aclOf(id)), '');
    assert.equal(guest.channels.get(id)!.canEnter, true);
  } finally {
    if (id != null) su.removeChannel(id);
    await su.flushed();
    su.disconnect();
    guest.disconnect();
  }
});

test('a temporary channel takes a password from the person who made it', { skip: !target || !process.env.MUMBLE_SUPERUSER_PASSWORD }, async () => {
  const su = await connect('SuperUser', process.env.MUMBLE_SUPERUSER_PASSWORD);
  const guest = await connect('tmpguest' + Date.now() % 100000);
  const name = `tmp-${Date.now()}`;
  try {
    const made = until<number>(res => su.on('channel', c => { if (c.name === name) res(c.id); }));
    su.createChannel(0, name, { temporary: true });
    const id = await made;
    const acl = until<ChannelAcl>(res => su.on('acl', a => { if (a.channelId === id) res(a); }));
    su.queryAcl(id);
    su.saveAcl(withPassword(await acl, 'temp pass'));
    await until<void>(res => {
      if (guest.channels.get(id)?.canEnter === false) return res();
      guest.on('channel', c => { if (c.id === id && !c.canEnter) res(); });
    });
  } finally {
    su.disconnect();
    guest.disconnect();
  }
});

test('the admin list: kept by the server, and only people with Write can change it', { skip: !target || !process.env.MUMBLE_SUPERUSER_PASSWORD }, async () => {
  const su = await connect('SuperUser', process.env.MUMBLE_SUPERUSER_PASSWORD);
  const guest = await connect('adminguest' + Date.now() % 100000);
  const rootText = async (c: MumbleClient) => {
    const root = c.channels.get(0)!;
    if (root.description || !root.descriptionHash) return root.description;
    const got = until<string>(res => { const off = c.on('channel', ch => { if (ch.id === 0 && ch.description) { off(); res(ch.description); } }); });
    c.requestBlob({ descriptions: [0] });
    return got;
  };
  const before = await rootText(su);
  try {
    // Long enough that the server only announces it by hash
    const text = withAdmins(`<p>${'Welcome. '.repeat(30)}</p>`, [41, 42]);
    const seen = until<void>(res => guest.on('channel', c => { if (c.id === 0) res(); }));
    su.updateChannel(0, { description: text });
    await seen;
    assert.deepEqual(parseAdmins(await rootText(guest)), [41, 42]);

    const denied = until<number>(res => guest.on('permissionDenied', d => res(d.permission)));
    guest.updateChannel(0, { description: withAdmins('', [guest.self!.session]) });
    assert.equal(await denied, PERM.Write);
    await su.flushed();
    assert.deepEqual(parseAdmins(await rootText(su)), [41, 42]);

    // Emptied: nothing is left to fetch, so the list can be published again
    const cleared = until<void>(res => guest.on('channel', c => { if (c.id === 0 && !c.descriptionHash) res(); }));
    su.updateChannel(0, { description: '' });
    await cleared;
  } finally {
    su.updateChannel(0, { description: before });
    await su.flushed();
    su.disconnect();
    guest.disconnect();
  }
});

test('profile pictures: sent as a texture, fetched by hash, an empty one removes it', { skip: !target }, async () => {
  const alice = await connect('pica' + Date.now() % 1000);
  const bob = await connect('picb' + Date.now() % 1000);
  let carol: MumbleClient | undefined;
  try {
    const picture = new Uint8Array(4000);
    picture.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (let i = 8; i < picture.length; i++) picture[i] = (i * 13) & 255;
    const aliceId = alice.session!;
    // Unregistered users may set one; others are told the hash only and ask for the bytes
    const announced = until<void>(res => bob.on('user', (u, changed) => { if (u.session === aliceId && changed.includes('textureHash')) res(); }));
    alice.setTexture(picture);
    await announced;
    assert.equal(bob.users.get(aliceId)!.texture, null, 'a new hash clears the old picture');
    const fetched = until<Uint8Array>(res => bob.on('user', (u, changed) => { if (u.session === aliceId && changed.includes('texture') && u.texture) res(u.texture); }));
    bob.requestBlob({ textures: [aliceId] });
    assert.deepEqual([...await fetched], [...picture]);
    // The hash is the SHA-1 of the bytes, so a client can tell the server already has its picture
    assert.equal(Buffer.from(bob.users.get(aliceId)!.textureHash!).toString('hex'), createHash('sha1').update(picture).digest('hex'));

    // Murmur announces the same picture again when it is sent again (mumh5 did on every connect).
    // A hash equal to the one held keeps the picture: nothing would fetch it again.
    const again = until<void>(res => bob.on('message', (name, msg) => { if (name === 'UserState' && msg.session === aliceId && msg.texture_hash) res(); }));
    alice.setTexture(picture);
    await again;
    assert.deepEqual([...bob.users.get(aliceId)!.texture ?? []], [...picture], 'the same hash keeps the picture');

    // Someone joining later gets the hash too
    carol = await connect('picc' + Date.now() % 1000);
    assert.ok(carol.users.get(aliceId)!.textureHash, 'late joiner sees the hash');

    // Over the image limit: dropped by the server without an answer, the old picture stays
    alice.setTexture(new Uint8Array(alice.config.imageMessageLength + 1000));
    await new Promise(r => setTimeout(r, 1200));
    assert.deepEqual([...bob.users.get(aliceId)!.texture!], [...picture]);

    // Removing sends an empty picture
    const removed = until<number>(res => bob.on('user', (u, changed) => { if (u.session === aliceId && changed.includes('texture')) res(u.texture!.length); }));
    alice.setTexture(new Uint8Array(0));
    assert.equal(await removed, 0);
  } finally {
    alice.disconnect();
    bob.disconnect();
    carol?.disconnect();
  }
});

test('image messages over the text limit must be well-formed XML', { skip: !target }, async () => {
  const alice = await connect('imgA' + Date.now() % 1000);
  const bob = await connect('imgB' + Date.now() % 1000);
  try {
    // Longer than the server's text limit (5000 by default), under its image limit
    const img = `<img src="data:image/jpeg;base64,${'A'.repeat(Math.max(8000, alice.config.messageLength + 1000))}"/>`;

    const denied = until<number>(res => alice.on('permissionDenied', d => res(d.type)));
    alice.sendText({ channels: [0] }, `<a href="https://x.example/f.png">f.png</a><br>${img}`);
    assert.equal(await denied, 4, 'unclosed <br> is invalid XML, server denies as TextTooLong');

    const got = until<string>(res => bob.on('text', m => res(m.html)));
    const ok = `<a href="https://x.example/f.png">f.png</a><br/>${img}`;
    alice.sendText({ channels: [0] }, ok);
    assert.equal(await got, ok);
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

test('bursts of messages are paced instead of dropped by the server', { skip: !target }, async () => {
  const alice = await connect('burstA' + Date.now() % 1000);
  const bob = await connect('burstB' + Date.now() % 1000);
  try {
    const got: string[] = [];
    const all = until<void>(res => bob.on('text', m => { got.push(m.html); if (got.length === 9) res(); }), 15000);
    for (let i = 0; i < 9; i++) alice.sendText({ channels: [0] }, `msg ${i}`);
    assert.ok(alice.queued > 0, 'some messages wait for the rate limit');
    await all;
    assert.deepEqual(got, Array.from({ length: 9 }, (_, i) => `msg ${i}`));
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

test('voice packets are relayed through the TCP tunnel in the negotiated format', { skip: !target }, async () => {
  const alice = await connect('voiceA' + Date.now() % 1000);
  const bob = await connect('voiceB' + Date.now() % 1000);
  try {
    assert.equal(alice.protobufVoice, true, '1.5 server uses the protobuf voice format');
    const frames: { session: number; frame: number; last: boolean; bytes: number }[] = [];
    const done = until<void>(res => bob.on('voice', raw => {
      const p = decodeVoice(raw);
      if (!p) return;
      frames.push({ session: p.session, frame: p.frame, last: p.last, bytes: p.opus.length });
      if (p.last) res();
    }));
    // Opus TOC byte 0x78: SILK wideband 20 ms frame, followed by filler
    const opus = new Uint8Array([0x78, ...new Array(40).fill(7)]);
    for (let i = 0; i < 5; i++) alice.sendVoiceTunnel(encodeVoice({ target: 0, frame: i * 2, opus, last: i === 4 }, alice.protobufVoice));
    await done;
    assert.equal(frames.length, 5);
    assert.ok(frames.every(f => f.session === alice.session && f.bytes === opus.length));
    assert.deepEqual(frames.map(f => f.frame), [0, 2, 4, 6, 8]);
    assert.equal(frames[4].last, true);
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

test('irregular bursts match the server bucket (whole-second leaks)', { skip: !target }, async () => {
  const alice = await connect('pace' + Date.now() % 1000);
  const bob = await connect('paceB' + Date.now() % 1000);
  try {
    const got: string[] = [];
    const total = 11;
    const all = until<void>(res => bob.on('text', m => { got.push(m.html); if (got.length === total) res(); }), 25000);
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    // Gaps that do not line up with whole seconds used to make the client overestimate
    const gaps = [0, 0, 0, 0, 0, 1900, 300, 300, 1400, 0, 0];
    for (let i = 0; i < total; i++) {
      await sleep(gaps[i]);
      alice.sendText({ channels: [0] }, `p${i}`);
    }
    await all;
    assert.deepEqual(got, gaps.map((_, i) => `p${i}`));
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

const superPw = process.env.MUMBLE_SUPERUSER_PASSWORD;

test('channel management and ACLs as SuperUser', { skip: !target || !superPw }, async () => {
  const admin = await connect('SuperUser', superPw);
  const guest = await connect('guest' + Date.now() % 1000);
  try {
    const name = 'acltest' + Date.now() % 100000;
    const byName = (n: string) => [...admin.channels.values()].find(c => c.name === n);
    const channelEvent = (pred: () => boolean) => until<void>(res => {
      if (pred()) return res();
      const off = admin.on('channel', () => { if (pred()) { off(); res(); } });
    });

    // Create, rename, describe, move
    admin.createChannel(0, name);
    await channelEvent(() => !!byName(name));
    const id = byName(name)!.id;
    admin.updateChannel(id, { name: name + 'x', description: 'about <b>this</b>', position: 3 });
    await channelEvent(() => admin.channels.get(id)?.name === name + 'x');
    assert.equal(admin.channels.get(id)!.description, 'about <b>this</b>');
    admin.createChannel(0, name + 'sub');
    await channelEvent(() => !!byName(name + 'sub'));
    const sub = byName(name + 'sub')!.id;
    admin.updateChannel(sub, { parent: id });
    await channelEvent(() => admin.channels.get(sub)?.parent === id);

    // Link and unlink
    admin.setLinks(id, [0], []);
    await channelEvent(() => !!admin.channels.get(id)?.links.has(0));
    admin.setLinks(id, [], [0]);
    await channelEvent(() => !admin.channels.get(id)?.links.has(0));

    // ACL: deny Enter for everyone in the channel, and a group with a registered member
    const acl = until<any>(res => admin.on('acl', a => { if (a.channelId === id) res(a); }));
    admin.queryAcl(id);
    const current = await acl;
    assert.ok(current.acls.some((a: any) => a.inherited), 'inherited rules from root are listed');
    current.acls.push({ applyHere: true, applySubs: true, inherited: false, userId: null, group: 'all', grant: 0, deny: 0x4 });
    current.groups.push({ name: 'mods', inherited: false, inherit: true, inheritable: true, add: [0], remove: [], inheritedMembers: [] });
    admin.saveAcl(current);
    const saved = until<any>(res => admin.on('acl', a => { if (a.channelId === id) res(a); }));
    setTimeout(() => admin.queryAcl(id), 300);
    const after = await saved;
    assert.ok(after.acls.some((a: any) => !a.inherited && a.group === 'all' && a.deny === 0x4), 'rule saved');
    assert.deepEqual(after.groups.find((g: any) => g.name === 'mods')?.add, [0], 'group member saved');

    // The rule is enforced: a guest may not enter
    const denied = until<number>(res => guest.on('permissionDenied', d => res(d.permission)));
    guest.joinChannel(id);
    assert.equal(await denied, 0x4);

    // Permissions: a guest may traverse the channel but not enter it; SuperUser gets no
    // permission messages at all and is treated as allowed everything
    const perms = until<number>(res => guest.on('permissions', (c, bits) => { if (c === id) res(bits); }));
    guest.requestPermissions(id);
    const bits = await perms;
    assert.equal(bits & 0x4, 0, 'guest cannot enter');
    assert.ok(bits & 0x2, 'guest can traverse');
    assert.equal(guest.can(id, 0x4), false);
    assert.equal(admin.can(id, 0x1), true);

    // Remove (subchannel goes with it)
    admin.removeChannel(id);
    await until<void>(res => admin.on('channelRemove', c => { if (c === id) res(); }));
    assert.ok(!admin.channels.has(sub));
  } finally {
    admin.disconnect();
    guest.disconnect();
  }
});

test('voice over encrypted UDP (OCB2) between two clients', { skip: !target }, async () => {
  const alice = await connectUdp('udpA' + Date.now() % 1000);
  const bob = await connectUdp('udpB' + Date.now() % 1000);
  try {
    // Both sides confirm UDP with encrypted pings
    await until<void>(res => { if (alice.udpOk) res(); else alice.on('udp', ok => { if (ok) res(); }); }, 8000);
    await until<void>(res => { if (bob.udpOk) res(); else bob.on('udp', ok => { if (ok) res(); }); }, 8000);
    assert.ok(alice.udpRtt >= 0);

    // Alice's voice goes out over UDP and reaches bob over UDP, not the TCP tunnel
    let tunneled = 0;
    const origSend = (alice as any).sendVoiceTunnel.bind(alice);
    (alice as any).sendVoiceTunnel = (p: Uint8Array) => { tunneled++; origSend(p); };
    const got = until<number>(res => {
      let n = 0;
      bob.on('voice', raw => { const p = decodeVoice(raw); if (p?.session === alice.session && ++n === 10) res(n); });
    });
    const opus = new Uint8Array([0x78, ...new Array(40).fill(9)]);
    for (let i = 0; i < 10; i++) alice.sendVoice(encodeVoice({ target: 0, frame: i * 2, opus, last: i === 9 }, alice.protobufVoice));
    assert.equal(await got, 10);
    assert.equal(tunneled, 0, 'nothing went through the TCP tunnel');
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});


test('file announcements with a preview pass the server as they are', { skip: !target }, async () => {
  const alice = await connect('annA' + Date.now() % 1000);
  const bob = await connect('annB' + Date.now() % 1000);
  try {
    const meta = { i: 'abc', n: 'clip--1.mp4', s: 5, m: 'video/mp4', c: 1500, h: 'ab'.repeat(32) };
    const html = announce(meta, `<b>clip--1.mp4</b> (5 B)<br/><img src="data:image/jpeg;base64,${'A'.repeat(20000)}"/>`);
    const got = until<string>(res => bob.on('text', m => res(m.html)));
    alice.sendText({ channels: [0] }, html);
    const arrived = await got;
    assert.equal(arrived, html);
    assert.equal(takeFiles(arrived).files[0].meta.n, 'clip--1.mp4');
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

test('a message to a channel and its subchannels: who gets it, and what a denied subchannel does', { skip: !target || !process.env.MUMBLE_SUPERUSER_PASSWORD }, async () => {
  const su = await connect('SuperUser', process.env.MUMBLE_SUPERUSER_PASSWORD);
  const stamp = Date.now() % 100000;
  // The sender stays in the root, outside the tree
  const sender = await connect(`treeS${stamp}`);
  const inTop = await connect(`treeA${stamp}`), inSub = await connect(`treeB${stamp}`), inDeep = await connect(`treeC${stamp}`), outside = await connect(`treeD${stamp}`);
  const readers = [inTop, inSub, inDeep, outside];
  const got = new Map(readers.concat(sender).map(c => [c, [] as { html: string; trees: number[]; channels: number[]; sessions: number[] }[]]));
  for (const [c, list] of got) c.on('text', m => list.push(m));
  const made: number[] = [];
  // Texts and rules are paced, so a ping alone could overtake them
  const handled = async (c: MumbleClient) => {
    while (c.queued) await new Promise(r => setTimeout(r, 50));
    await c.flushed();
  };
  const make = async (parent: number, name: string) => {
    const id = until<number>(res => { const off = su.on('channel', c => { if (c.name === name && c.parent === parent) { off(); res(c.id); } }); });
    su.createChannel(parent, name);
    made.push(await id);
    return id;
  };
  const enter = async (c: MumbleClient, id: number) => {
    c.joinChannel(id);
    await until<void>(res => { const look = () => { if (su.users.get(c.session!)?.channelId === id) { off(); res(); } }; const off = su.on('user', look); look(); });
  };
  // Who got the message, once the server has handled everything sent before
  const reached = async (tree: number, html: string) => {
    sender.sendText({ trees: [tree] }, html);
    await handled(sender);
    await Promise.all(readers.map(r => r.flushed()));
    return readers.map(r => got.get(r)!.filter(m => m.html === html).length);
  };
  try {
    const top = await make(0, `tree-${stamp}`), sub = await make(top, 'sub'), deep = await make(sub, 'deep'), other = await make(0, `other-${stamp}`);
    await enter(inTop, top);
    await enter(inSub, sub);
    await enter(inDeep, deep);
    await enter(outside, other);

    assert.deepEqual(await reached(top, 'to the tree'), [1, 1, 1, 0], 'the channel and nested subchannels, nobody else');
    const m = got.get(inDeep)!.at(-1)!;
    assert.deepEqual([m.trees, m.channels, m.sessions], [[top], [], []], 'the reader learns which tree it went to');
    assert.deepEqual(await reached(0, 'to everyone'), [1, 1, 1, 1], 'from the root it reaches every channel');
    assert.equal(got.get(sender)!.length, 0, 'the sender gets no copy');

    // Not allowed in a subchannel: it and what is below are left out, and the server says nothing
    const denials: number[] = [];
    sender.on('permissionDenied', d => denials.push(d.channelId ?? -1));
    const deny = async (id: number) => {
      const acl = until<ChannelAcl>(res => { const off = su.on('acl', a => { if (a.channelId === id) { off(); res(a); } }); });
      su.queryAcl(id);
      const rules = await acl;
      su.saveAcl({ ...rules, acls: [...rules.acls.filter(r => !r.inherited),
        { applyHere: true, applySubs: false, inherited: false, userId: null, group: 'all', grant: 0, deny: PERM.TextMessage }] });
      await handled(su);
    };
    await deny(sub);
    const direct = until<number | null>(res => { const off = sender.on('permissionDenied', d => { off(); res(d.channelId); }); });
    sender.sendText({ channels: [sub] }, 'straight to it');
    assert.equal(await direct, sub, 'the rule holds for a message to that channel alone');
    denials.length = 0;
    assert.deepEqual(await reached(top, 'around the denied one'), [1, 0, 0, 0], 'deep is left out too, although it would allow it');
    assert.deepEqual(denials, [], 'without a word from the server');

    // Not allowed in the channel itself: refused as a whole
    await deny(top);
    assert.deepEqual(await reached(top, 'refused'), [0, 0, 0, 0]);
    assert.deepEqual(denials, [top]);
  } finally {
    for (const id of made.filter(id => su.channels.get(id)?.parent === 0)) su.removeChannel(id);
    await handled(su);
    for (const c of [su, sender, ...readers]) c.disconnect();
  }
});

test('a poke reaches one person as a private message with its marker intact', { skip: !target }, async () => {
  const alice = await connect('pokeA' + Date.now() % 1000);
  const bob = await connect('pokeB' + Date.now() % 1000);
  try {
    const got = until<{ html: string; users: number[]; channels: number[] }>(res => bob.on('text', m => res({ html: m.html, users: m.sessions, channels: m.channels })));
    alice.sendText({ users: [bob.session!] }, encodePoke('Hey wake up! <3'));
    const arrived = await got;
    assert.equal(arrived.channels.length, 0);
    assert.equal(decodePoke(arrived.html), 'Hey wake up! <3');
  } finally {
    alice.disconnect();
    bob.disconnect();
  }
});

test('a file reaches two people through the server a window at a time, chat stays quick meanwhile', { skip: !target, timeout: 90000 }, async () => {
  const alice = await connect('fileA' + Date.now() % 1000);
  const bob = await connect('fileB' + Date.now() % 1000);
  const carol = await connect('fileC' + Date.now() % 1000);
  try {
    const form = pieceForm(alice.config);
    const c = pieceBytes(alice.config);
    const data = new Uint8Array(c * 20 + 1234);
    for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
    const meta = { s: data.length, c };
    const count = pieceCount(meta);
    const sender = new Sender();
    const assembler = new FileAssembler();
    const size = windowSize(c);
    const done: number[] = [];
    // Pieces sent to each receiver that it has not read yet: what the server holds for it
    const onTheWay = new Map<number, number>();
    let most = 0;
    let pumping: Promise<void> | null = null;
    const startPump = () => {
      if (pumping || !sender.busy) return;
      pumping = pump({
        client: alice, sender, alive: () => true,
        read: async (_f, k) => pieceMessage(form, 'f1', k, encode15(data.subarray(k * c, k * c + pieceSize(meta, k)))),
        done: r => done.push(r), gone: () => {},
        sent: (_f, _k, to) => {
          for (const r of to) onTheWay.set(r, (onTheWay.get(r) ?? 0) + 1);
          most = Math.max(most, ...onTheWay.values());
        }
      }).finally(() => { pumping = null; startPump(); });
    };
    alice.on('pluginData', async (from, id, packet) => {
      if (id !== FILE_DATA_ID) return;
      const sig = await assembler.push(from, packet);
      if (sig?.type !== FILE.want) return;
      const body = JSON.parse(sig.text!);
      sender.want('f1', from, fromRanges(body.r, count)!, { cap: size, q: body.q });
      startPump();
    });
    const ask = async (who: MumbleClient, w: SourceWindow, have: (k: number) => boolean) => {
      const { pieces, q } = w.ask(have);
      for (const packet of await encodeFileSignal(FILE.want, { i: 'f1', r: toRanges(pieces), q })) {
        who.sendPluginData([alice.session!], FILE_DATA_ID, packet);
      }
    };
    const receive = (who: MumbleClient) => {
      const parts: Uint8Array[] = [];
      const w = new SourceWindow(Array.from({ length: count }, (_, k) => k), size);
      let n = 0;
      const got = until<Uint8Array>(res => who.on('text', m => {
        if (!isPiece(m.html)) return;
        const p = parsePiece(m.html)!;
        assert.equal(m.actor, alice.session);
        onTheWay.set(who.session!, onTheWay.get(who.session!)! - 1);
        if (!parts[p.index]) n++;
        parts[p.index] = decode15(p.payload, pieceSize(meta, p.index))!;
        if (w.got(p.index)) ask(who, w, k => !!parts[k]);
        if (n === count) {
          const all = new Uint8Array(data.length);
          parts.forEach((x, k) => all.set(x, k * c));
          res(all);
        }
      }), 80000);
      ask(who, w, k => !!parts[k]);
      return got;
    };
    const t0 = Date.now();
    const bobGot = receive(bob), carolGot = receive(carol);
    // A chat message in the middle of the transfer still goes out at once
    await new Promise(r => setTimeout(r, 2500));
    const chatAt = Date.now();
    const chat = until<number>(res => bob.on('text', m => { if (m.html === 'during') res(Date.now() - chatAt); }));
    alice.sendText({ channels: [0] }, 'during');
    const latency = await chat;
    assert.deepEqual(await bobGot, data);
    assert.deepEqual(await carolGot, data);
    const secs = (Date.now() - t0) / 1000;
    await pumping;
    assert.deepEqual([...new Set(done)].sort(), [bob.session, carol.session].sort());
    assert.ok(most <= size, `${most} pieces were on their way to one person (window ${size})`);
    console.log(`  ${(data.length / 1024).toFixed(0)} KB in ${count} pieces to 2 people: ${secs.toFixed(1)} s, ${(data.length / 1024 / secs).toFixed(0)} KB/s, at most ${most} on the way; chat during it took ${latency} ms`);
    assert.ok(latency < 1500, `chat message waited ${latency} ms`);
  } finally {
    alice.disconnect();
    bob.disconnect();
    carol.disconnect();
  }
});

test('the access checker agrees with the server on random rules', { skip: !target || !superPw, timeout: 240000 }, async () => {
  const su = await connect('SuperUser', superPw);
  const tag = Date.now() % 100000;
  const [a, b, guest] = await Promise.all([connect(`acca${tag}`), connect(`accb${tag}`), connect(`accg${tag}`)]);
  const token = 'AccessKey';
  guest.setTokens([token.toLowerCase()]);
  const people = [a, b, guest];
  const aclOf = (id: number) => until<ChannelAcl>(res => {
    const off = su.on('acl', x => { if (x.channelId === id) { off(); res(x); } });
    su.queryAcl(id);
  }, 20000);
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  const makeChannel = async (parent: number, name: string) => {
    su.createChannel(parent, name);
    await poll(() => [...su.channels.values()].some(c => c.name === name));
    return [...su.channels.values()].find(c => c.name === name)!.id;
  };
  const baseRoot = await aclOf(0);
  let parentId = -1;
  try {
    for (const c of [a, b]) {
      su.register(c.self!.session);
      await poll(() => c.self?.userId != null);
    }
    parentId = await makeChannel(0, `access${tag}`);
    const childId = await makeChannel(parentId, `inner${tag}`);
    su.setUserState(a.self!.session, { channel_id: parentId });
    su.setUserState(b.self!.session, { channel_id: childId });
    await poll(() => a.self?.channelId === parentId && b.self?.channelId === childId);
    const ids = [a.self!.userId!, b.self!.userId!];

    // Fixed seed: a failure can be repeated
    let seed = 20261121;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 16) % n; };
    const pick = <T>(list: T[]) => list[rnd(list.length)];
    const some = () => ids.filter(() => rnd(3) === 0);
    const bits = Object.values(PERM) as number[];
    const mask = bits.reduce((x, y) => x | y, 0);
    const someBits = () => { let v = 0; for (let i = rnd(3) + 1; i > 0; i--) v |= pick(bits); return v; };
    const specs = ['all', 'auth', 'in', 'out', 'sub', 'sub,0,1', 'sub,-1,1,2', '~in', '~out', '~sub', '!auth', '!in', 'none', 'strong',
      'team', '!team', '~team', '!~team', `$${a.self!.hash}`, `!$${b.self!.hash}`, `#${token}`, `!#${token}`];
    const randomRules = () => Array.from({ length: rnd(5) + 1 }, () => {
      const grant = someBits();
      const deny = rnd(2) ? someBits() & ~grant : 0;
      const byUser = rnd(6) === 0;
      return { applyHere: rnd(4) > 0, applySubs: rnd(4) > 0, inherited: false, userId: byUser ? pick(ids) : null, group: byUser ? null : pick(specs), grant, deny };
    });
    const randomGroup = () => ({ name: 'team', inherited: false, inherit: rnd(4) > 0, inheritable: rnd(4) > 0, add: some(), remove: some(), inheritedMembers: [] });

    const path = [0, parentId, childId];
    const parents = (id: number) => su.channels.get(id)?.parent;
    for (let round = 0; round < 8; round++) {
      su.saveAcl({ ...baseRoot, groups: [...baseRoot.groups, randomGroup()], acls: [...baseRoot.acls, ...randomRules()] });
      su.saveAcl({ channelId: parentId, inheritAcls: rnd(4) > 0, groups: rnd(2) ? [randomGroup()] : [], acls: randomRules() });
      su.saveAcl({ channelId: childId, inheritAcls: rnd(4) > 0, groups: rnd(2) ? [randomGroup()] : [], acls: randomRules() });
      const levels: AccessLevel[] = [];
      for (const id of path) {
        const acl = await aclOf(id);
        levels.push({ channelId: id, name: String(id), inheritAcls: acl.inheritAcls, rules: acl.acls, groups: acl.groups });
      }
      await su.flushed();
      for (const c of people) {
        const who: Person = { userId: c.self!.userId, hash: c.self!.hash, channelId: c.self!.channelId, tokens: c === guest ? [token.toLowerCase()] : [], strong: false };
        const server = new Map<number, number>();
        for (const id of path) {
          await c.flushed();
          const got = until<number>(res => { const off = c.on('permissions', (ch, p) => { if (ch === id) { off(); res(p); } }); });
          c.requestPermissions(id);
          server.set(id, (await got) & mask);
        }
        path.forEach((id, i) => {
          const upTo = levels.slice(0, i + 1);
          const where = `round ${round}, user ${c.self!.name}, channel ${i}`;
          assert.equal(effectivePermissions(upTo, who, parents) & mask, server.get(id), where);
          for (const bit of bits) {
            const rootOnly = (bit & ROOT_ONLY) !== 0;
            const wanted = bit === PERM.Kick ? PERM.Kick | PERM.Ban : bit;
            const allowed = (server.get(rootOnly ? 0 : id)! & wanted) !== 0;
            assert.equal(explain(upTo, who, bit, parents).verdict, allowed ? 'allowed' : 'denied', `${where}, bit ${bit}`);
          }
        });
      }
    }
  } finally {
    su.saveAcl(baseRoot);
    if (parentId >= 0) su.removeChannel(parentId);
    // Saves are paced: the answer to this query means the server has the old rules back
    await aclOf(0);
    for (const c of [a, b, guest, su]) c.disconnect();
  }
});

test('removing a registration: the server forgets the id and gives it to the next person', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const [gone, next] = await Promise.all([connect(`unrega${tag}`), connect(`unregb${tag}`)]);
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  const aclOf = () => until<ChannelAcl>(res => {
    const off = su.on('acl', x => { if (x.channelId === 0) { off(); res(x); } });
    su.queryAcl(0);
  }, 15000);
  const userList = () => until<{ id: number; name: string }[]>(res => {
    const off = su.on('userList', list => { off(); res(list); });
    su.queryUserList();
  });
  const baseAcl = await aclOf();
  try {
    su.register(gone.self!.session);
    await poll(() => gone.self?.userId != null);
    const id = gone.self!.userId!;
    const made = createRole(baseAcl, 'Leaver', `u${tag}`);
    const withRule = setMember(made.acl, made.group, id, true);
    withRule.acls = [...withRule.acls, { applyHere: true, applySubs: true, inherited: false, userId: id, group: null, grant: PERM.Move, deny: 0 }];
    su.saveAcl(withRule);
    const saved = await aclOf();
    assert.deepEqual(roleMembers(saved, made.group), [id]);

    // Without Register the server refuses
    const denied = until<number>(res => { const off = next.on('permissionDenied', d => { off(); res(d.permission); }); });
    next.removeRegistration(id);
    assert.equal(await denied, PERM.Register);

    // A name a bystander had learned for this id
    next.registeredNames.set(id, gone.self!.name);

    su.removeRegistration(id);
    assert.ok(!(await userList()).some(u => u.id === id), 'no longer listed');
    const seen = su.users.get(gone.session!)!;
    await poll(() => seen.userId == null && gone.self?.userId == null && next.users.get(gone.session!)?.userId == null);
    assert.ok(!next.registeredNames.has(id), 'a bystander forgets the name');
    const after = await aclOf();
    assert.deepEqual(roleMembers(after, made.group), []);
    assert.ok(!after.acls.some(r => r.userId === id));
    // What a dialog that read the rules earlier does to its copy matches the server
    assert.deepEqual(roleMembers(forgetUser(saved, id), made.group), []);
    assert.ok(!forgetUser(saved, id).acls.some(r => r.userId === id));

    su.register(next.self!.session);
    await poll(() => next.self?.userId != null);
    assert.equal(next.self!.userId, id, 'the id is used again');
    su.removeRegistration(id);
    await poll(() => next.self?.userId == null);
  } finally {
    su.saveAcl(baseAcl);
    await aclOf();
    for (const c of [gone, next, su]) c.disconnect();
  }
});

test('renaming a registration: at once, by id, and a taken name is not kept', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const [first, second, renamed, offline, taken] = ['rena', 'renb', 'renc', 'rend', 'RENB'].map(n => n + tag);
  const identity = generateIdentity(first);
  const su = await connect('SuperUser', superPw);
  const [person, other] = await Promise.all([connect(first, '', identity), connect(second)]);
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  const aclOf = () => until<ChannelAcl>(res => {
    const off = su.on('acl', x => { if (x.channelId === 0) { off(); res(x); } });
    su.queryAcl(0);
  }, 15000);
  const listed = async (id: number) => (await until<RegisteredUser[]>(res => {
    const off = su.on('userList', list => { off(); res(list); });
    su.queryUserList();
  })).find(u => u.id === id)?.name;
  const baseAcl = await aclOf();
  const ids: number[] = [];
  let again: MumbleClient | undefined;
  try {
    su.register(person.self!.session);
    await poll(() => person.self?.userId != null);
    su.register(other.self!.session);
    await poll(() => other.self?.userId != null);
    const id = person.self!.userId!;
    ids.push(id, other.self!.userId!);
    const made = createRole(baseAcl, 'Renamed', `n${tag}`);
    su.saveAcl(setMember(made.acl, made.group, id, true));
    assert.deepEqual(roleMembers(await aclOf(), made.group), [id]);

    // Without Register the server refuses
    const denied = until<number>(res => { const off = other.on('permissionDenied', d => { off(); res(d.permission); }); });
    other.renameRegistration(id, renamed);
    assert.equal(await denied, PERM.Register);

    // An entry without a name would delete the registration
    assert.equal(su.renameRegistration(id, ''), false);
    assert.equal(su.renameRegistration(id, ' \t '), false);
    assert.equal(await listed(id), first);

    // Online: everyone sees it at once, and nobody is disconnected
    assert.equal(su.renameRegistration(id, renamed), true);
    assert.equal(await listed(id), renamed);
    await poll(() => person.self?.name === renamed && other.users.get(person.session!)?.name === renamed);
    assert.equal(person.self!.userId, id);

    // Taken, whatever the case: not kept, but announced for the person online until the kept name is sent
    su.renameRegistration(id, taken);
    assert.equal(await listed(id), renamed);
    await poll(() => other.users.get(person.session!)?.name === taken);
    su.renameRegistration(id, renamed);
    await poll(() => other.users.get(person.session!)?.name === renamed);
    assert.equal(await listed(id), renamed);

    // Not allowed: refused with a denial, and nothing is announced
    const invalid = until<void>(res => { const off = su.on('permissionDenied', () => { off(); res(); }); });
    su.renameRegistration(id, 'no>name');
    await invalid;
    assert.equal(await listed(id), renamed);
    assert.equal(person.self!.name, renamed);

    // Offline, and the next login: the certificate counts, also under the first name
    person.disconnect();
    await poll(() => !su.users.has(person.session!));
    su.renameRegistration(id, offline);
    assert.equal(await listed(id), offline);
    again = await connect(first, '', identity);
    assert.deepEqual([again.self!.name, again.self!.userId], [offline, id]);
    assert.deepEqual(roleMembers(await aclOf(), made.group), [id], 'groups go by id');
  } finally {
    for (const id of ids) su.removeRegistration(id);
    su.saveAcl(baseAcl);
    await aclOf();
    for (const c of [person, other, again, su]) c?.disconnect();
  }
});

test('bans: read, added, edited and removed one at a time, and what Murmur makes of them', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const identity = generateIdentity(`banned${tag}`);
  const draft = (d: Partial<BanDraft>, old: Ban | null = null) => {
    const r = banFromDraft({ ...draftOf(old), ...d }, old);
    assert.ok('ban' in r);
    return r.ban;
  };
  const listed = async () => { const l = await readBans(su); assert.ok(l); return l; };
  const refused = (name: string, id?: ReturnType<typeof generateIdentity>) =>
    until<boolean>(res => { void connect(name, '', id).then(c => { c.disconnect(); res(false); }, () => res(true)); });
  const before = await listed();
  const mine = async () => (await listed()).filter(b => !before.some(x => JSON.stringify(x) === JSON.stringify(b)));
  let guest: MumbleClient | undefined;
  try {
    // The exact bytes come back, for both families
    const v4 = draft({ address: '203.0.113.0', mask: '24', name: `v4 ${tag}`, reason: 'net <b>', unit: 'day', amount: '7' });
    const v6 = draft({ address: '2001:db8::1', mask: '64', reason: `v6 ${tag}` });
    for (const add of [v4, v6]) assert.equal((await changeBans(su, { add })).result, 'done');
    const [four, six] = await mine();
    assert.match(four.start!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, 'the server sets the start');
    assert.deepEqual({ ...four, start: null }, v4);
    assert.deepEqual({ ...six, start: null }, v6);

    // Only the edited entry changes
    const edited = draft({ reason: 'edited', unit: 'permanent' }, four);
    assert.equal((await changeBans(su, { remove: four, add: edited })).result, 'done');
    assert.deepEqual(await mine(), [edited, six]);
    assert.equal((await changeBans(su, { remove: four })).result, 'gone');
    assert.deepEqual(await mine(), [edited, six]);

    // What Murmur drops without a word counts as refused
    assert.equal((await changeBans(su, { add: { ...v6, mask: 4 } })).result, 'refused');

    // By certificate alone: that person is kept out once they left, others are not
    guest = await connect(`banned${tag}`, '', identity);
    await until<void>(res => { const t = setInterval(() => { if (su.users.get(guest!.session!)?.hash) { clearInterval(t); res(); } }, 25); });
    const hash = su.users.get(guest.session!)!.hash;
    assert.equal((await changeBans(su, { add: draft({ hash: hash.toUpperCase() }) })).result, 'done');
    assert.ok(su.users.has(guest.session!), 'still connected');

    // Without Ban nothing is read, so nothing is written
    assert.deepEqual(await changeBans(guest, { add: v4 }), { result: 'unread', bans: null });
    guest.disconnect();
    await until<void>(res => { const t = setInterval(() => { if (!su.users.has(guest!.session!)) { clearInterval(t); res(); } }, 25); });
    assert.equal(await refused(`banned${tag}`, identity), true);
    assert.equal(await refused(`free${tag}`), false);
    const byHash = (await mine()).find(b => b.hash === hash)!;
    assert.equal((await changeBans(su, { remove: byHash })).result, 'done');
    assert.equal(await refused(`banned${tag}`, identity), false);

    // As the user menu bans: by address and certificate
    guest = await connect(`banned${tag}`, '', identity);
    su.kick(guest.session!, 'from the menu', true);
    await until<void>(res => guest!.on('close', () => res()));
    const kicked = (await mine()).find(b => b.reason === 'from the menu')!;
    assert.deepEqual([kicked.name, kicked.hash, kicked.duration], [`banned${tag}`, hash, 0]);
    assert.equal(await refused(`banned${tag}`, identity), true);
    assert.equal((await changeBans(su, { remove: kicked })).result, 'done');
    assert.equal(await refused(`banned${tag}`, identity), false);
    assert.deepEqual(await mine(), [edited, six]);
  } finally {
    for (const b of await mine()) await changeBans(su, { remove: b });
    guest?.disconnect();
    su.disconnect();
  }
});

test('Register without Write: the list arrives, and registering, renaming and removing work', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const [helper, guest] = await Promise.all([connect(`regh${tag}`), connect(`regg${tag}`)]);
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  const aclOf = () => until<ChannelAcl>(res => {
    const off = su.on('acl', x => { if (x.channelId === 0) { off(); res(x); } });
    su.queryAcl(0);
  }, 15000);
  const listFor = (c: MumbleClient) => until<RegisteredUser[]>(res => {
    const off = c.on('userList', list => { off(); res(list); });
    c.queryUserList();
  });
  const denialOf = (ask: () => void) => {
    const denied = until<number>(res => { const off = helper.on('permissionDenied', d => { off(); res(d.permission); }); });
    ask();
    return denied;
  };
  const baseAcl = await aclOf();
  let id: number | null = null;
  try {
    // With neither permission the list is refused
    assert.equal(await denialOf(() => helper.queryUserList()), PERM.Register);

    su.saveAcl({ ...baseAcl, acls: [...baseAcl.acls,
      { applyHere: true, applySubs: true, inherited: false, userId: null, group: `$${helper.self!.hash}`, grant: PERM.Register, deny: 0 }] });
    await aclOf();
    helper.requestPermissions(0);
    await poll(() => helper.can(0, PERM.Register) === true);
    assert.equal(helper.can(0, PERM.Write), false);

    const denials: number[] = [];
    const off = helper.on('permissionDenied', d => denials.push(d.permission));
    helper.register(guest.self!.session);
    await poll(() => guest.self?.userId != null);
    id = guest.self!.userId!;
    const entry = (await listFor(helper)).find(u => u.id === id);
    assert.equal(entry?.name, `regg${tag}`);
    assert.ok(entry.lastSeen != null, 'with the time');
    helper.renameRegistration(id, `regr${tag}`);
    assert.equal((await listFor(helper)).find(u => u.id === id)?.name, `regr${tag}`);
    helper.removeRegistration(id);
    assert.ok(!(await listFor(helper)).some(u => u.id === id));
    id = null;
    off();
    assert.deepEqual(denials, []);

    // The root rules stay closed, which is why the dialog does not ask for them
    assert.equal(await denialOf(() => helper.queryAcl(0)), PERM.Write);
  } finally {
    if (id != null) su.removeRegistration(id);
    su.saveAcl(baseAcl);
    await aclOf();
    for (const c of [helper, guest, su]) c.disconnect();
  }
});

test('removing several registrations with Register only: whoever is online or seen since stays', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const helper = await connect(`manyh${tag}`);
  const guests = await Promise.all([0, 1, 2, 3].map(i => connect(`many${i}x${tag}`)));
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  const aclOf = () => until<ChannelAcl>(res => {
    const off = su.on('acl', x => { if (x.channelId === 0) { off(); res(x); } });
    su.queryAcl(0);
  }, 15000);
  const listed = () => until<number[]>(res => {
    const off = su.on('userList', list => { off(); res(list.map(u => u.id)); });
    su.queryUserList();
  });
  const baseAcl = await aclOf();
  let ids: number[] = [];
  try {
    for (const g of guests) su.register(g.self!.session);
    await poll(() => guests.every(g => g.self?.userId != null));
    ids = guests.map(g => g.self!.userId!);
    const people = guests.map(g => ({ id: g.self!.userId!, name: g.self!.name }));
    for (const g of guests.slice(1)) g.disconnect();
    await poll(() => guests.slice(1).every(g => !su.users.has(g.session!)));

    // Without Register nothing is sent
    assert.equal((await removeSeveral(helper, people, null)).result, 'unread');
    const still = await listed();
    assert.ok(ids.every(id => still.includes(id)));
    su.saveAcl({ ...baseAcl, acls: [...baseAcl.acls,
      { applyHere: true, applySubs: true, inherited: false, userId: null, group: `$${helper.self!.hash}`, grant: PERM.Register, deny: 0 }] });
    await aclOf();

    // All were seen just now
    const recent = await removeSeveral(helper, people, Date.now() - 3_600_000);
    assert.deepEqual([recent.removed, recent.kept], [[], people]);
    const before = await listed();
    assert.ok(ids.every(id => before.includes(id)));

    // A time later than all of them: only the one online stays, and the one not named
    const r = await removeSeveral(helper, people.slice(0, 3), Date.now() + 3_600_000);
    assert.deepEqual(r, { result: 'done', removed: people.slice(1, 3), kept: [people[0]], refused: [] });
    const after = await listed();
    assert.deepEqual(ids.filter(id => after.includes(id)), [ids[0], ids[3]]);
  } finally {
    if (ids.length) su.removeRegistrations(ids);
    su.saveAcl(baseAcl);
    await aclOf();
    for (const c of [helper, guests[0], su]) c.disconnect();
  }
});

test('last seen and last channel: UTC, kept after leaving, a deleted channel becomes 0', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const person = await connect(`seen${tag}`);
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  let raw: string | undefined;
  su.on('message', (name, msg) => { if (name === 'UserList') raw = msg.users.find((u: any) => u.name === `seen${tag}`)?.last_seen; });
  const entry = async () => {
    const list = await until<RegisteredUser[]>(res => {
      const off = su.on('userList', l => { off(); res(l); });
      su.queryUserList();
    });
    return list.find(u => u.name === `seen${tag}`);
  };
  const entryWhen = async (ok: (u: RegisteredUser) => boolean) => {
    for (let i = 0; i < 30; i++) {
      const u = await entry();
      if (u && ok(u)) return u;
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('the list never said so');
  };
  const byName = (name: string) => [...su.channels.values()].find(c => c.name === name);
  let id: number | undefined;
  try {
    su.register(person.self!.session);
    await poll(() => person.self?.userId != null);
    id = person.self!.userId!;
    su.createChannel(0, `seen-${tag}`);
    await poll(() => !!byName(`seen-${tag}`) && person.channels.has(byName(`seen-${tag}`)!.id));
    const channel = byName(`seen-${tag}`)!;
    person.joinChannel(channel.id);
    const there = await entryWhen(u => u.lastChannel === channel.id);
    // The same clock as ours, whatever the server's time zone is
    assert.match(raw!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.ok(Math.abs(Date.now() - there.lastSeen!) < 30000, `${raw} is about now`);
    assert.equal(lastChannelName(lastChannelOf(there, su.channels), su.channels), `seen-${tag}`);

    person.disconnect();
    await poll(() => ![...su.users.values()].some(u => u.userId === id));
    const left = await entryWhen(u => u.lastSeen! >= there.lastSeen!);
    assert.equal(left.lastChannel, channel.id);

    su.removeChannel(channel.id);
    await poll(() => !su.channels.has(channel.id));
    const after = await entryWhen(u => u.lastChannel !== channel.id);
    assert.equal(after.lastChannel, 0);
    assert.equal(lastChannelOf(after, su.channels), null, 'not shown as the root channel');
  } finally {
    if (id != null) su.removeRegistration(id);
    const channel = byName(`seen-${tag}`);
    if (channel) su.removeChannel(channel.id);
    await su.flushed();
    for (const c of [person, su]) c.disconnect();
  }
});

test('listening to channels: told to people who were there and who come later, forgotten with the channel', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const listener = await connect(`ear${tag}`);
  let late: MumbleClient | undefined;
  const poll = (ok: () => boolean) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, 8000);
  const names = [`ear-a${tag}`, `ear-b${tag}`];
  const byName = (name: string) => [...su.channels.values()].find(c => c.name === name);
  const heard = (c: MumbleClient) => [...c.users.get(listener.session!)?.listening ?? []].sort((x, y) => x - y);
  const same = (c: MumbleClient, ids: number[]) => heard(c).join() === ids.join();
  try {
    for (const name of names) su.createChannel(0, name);
    await poll(() => names.every(n => byName(n) && listener.channels.has(byName(n)!.id)));
    const ids = names.map(n => byName(n)!.id).sort((x, y) => x - y);
    listener.send('UserState', { session: listener.session, listening_channel_add: ids });
    await poll(() => same(su, ids));
    assert.equal(su.users.get(listener.session!)!.channelId, listener.self!.channelId, 'still where they were');

    // Someone who connects afterwards hears about it as well
    late = await connect(`late${tag}`);
    await poll(() => same(late!, ids));

    listener.send('UserState', { session: listener.session, listening_channel_remove: [ids[0]] });
    await poll(() => same(su, [ids[1]]) && same(late!, [ids[1]]));

    su.removeChannel(ids[1]);
    await poll(() => !su.channels.has(ids[1]) && !late!.channels.has(ids[1]));
    assert.deepEqual([heard(su), heard(late)], [[], []]);

    listener.send('UserState', { session: listener.session, listening_channel_add: [ids[0]] });
    await poll(() => same(su, [ids[0]]));
    const session = listener.session!;
    listener.disconnect();
    await poll(() => !su.users.has(session));
  } finally {
    for (const name of names) { const c = byName(name); if (c) su.removeChannel(c.id); }
    await su.flushed();
    for (const c of [listener, late, su]) c?.disconnect();
  }
});

test('roles: enforced by the server, readable by everyone, keys grant them, members cannot forge them', { skip: !target || !superPw, timeout: 60000 }, async () => {
  const tag = Date.now() % 100000;
  const su = await connect('SuperUser', superPw);
  const [member, keyHolder, outsider] = await Promise.all([connect(`rolem${tag}`), connect(`rolek${tag}`), connect(`roleo${tag}`)]);
  const poll = (ok: () => boolean, ms = 8000) => until<void>(res => {
    const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 25);
  }, ms);
  const aclOf = (id: number) => until<ChannelAcl>(res => {
    const off = su.on('acl', x => { if (x.channelId === id) { off(); res(x); } });
    su.queryAcl(id);
  }, 15000);
  const holds = async (c: MumbleClient, bit: number) => {
    await c.flushed();
    const got = until<number>(res => { const off = c.on('permissions', (ch, p) => { if (ch === 0) { off(); res(p); } }); });
    c.requestPermissions(0);
    return ((await got) & bit) !== 0;
  };
  const rootText = async (c: MumbleClient) => {
    const root = c.channels.get(0)!;
    if (root.description || !root.descriptionHash) return root.description;
    const got = until<string>(res => { const off = c.on('channel', ch => { if (ch.id === 0 && ch.description) { off(); res(ch.description); } }); });
    c.requestBlob({ descriptions: [0] });
    return got;
  };
  const baseAcl = await aclOf(0);
  const baseText = await rootText(su);
  try {
    su.register(member.self!.session);
    await poll(() => member.self?.userId != null);
    const id = member.self!.userId!;

    const made = createRole(baseAcl, 'Moderator', 'tst');
    let acl = setCell(made.acl, roleTarget(made.group), PERM.Move, 'allow');
    acl = setMember(acl, made.group, id, true);
    acl = addKey(acl, made.group, 'ABCD-EFGH-JKLM');
    const roles = rolesFromAcl(acl, null).map(r => (r.g === made.group ? { ...r, n: 'Moderator', c: '#6fb3ff', i: 'star' } : r));
    const ready = prepareRoles(acl, roles);
    const text = withRoles(`<p>${'Welcome. '.repeat(30)}</p>`, docFromRoles(roles));
    const seen = until<void>(res => { const off = outsider.on('channel', c => { if (c.id === 0) { off(); res(); } }); });
    su.saveAcl(ready);
    su.updateChannel(0, { description: text });
    await seen;

    const back = await aclOf(0);
    assert.deepEqual(roleMembers(back, made.group), [id]);
    assert.ok(await holds(member, PERM.Move), 'the role gives its member the permission');
    assert.ok(!(await holds(outsider, PERM.Move)), 'nobody else has it');
    keyHolder.setTokens(['mk.abcd-efgh-jklm.' + made.group]);
    assert.ok(await holds(keyHolder, PERM.Move), 'the key gives it, in any case');

    // A member without Write reads the published data but cannot change it
    const doc = parseRoles(await rootText(outsider))!;
    assert.deepEqual(doc.roles.find(r => r.g === made.group)!.m, [id]);
    assert.equal(doc.roles.find(r => r.g === made.group)!.i, 'star');
    assert.ok(!(await rootText(outsider)).includes('ABCD-EFGH-JKLM'), 'keys are not published');
    const denied = until<number>(res => { const off = member.on('permissionDenied', d => { off(); res(d.permission); }); });
    member.updateChannel(0, { description: withRoles('', docFromRoles([{ ...roles[0], m: [id] }])) });
    assert.equal(await denied, PERM.Write);
    const deniedAcl = until<number>(res => { const off = member.on('permissionDenied', d => { off(); res(d.permission); }); });
    member.saveAcl(setMember(back, made.group, id, false));
    assert.equal(await deniedAcl, PERM.Write);
  } finally {
    su.saveAcl(baseAcl);
    su.updateChannel(0, { description: baseText });
    await aclOf(0);
    for (const c of [member, keyHolder, outsider, su]) c.disconnect();
  }
});

test('a display name reaches everyone in the comment, the account name stays', { skip: !target, timeout: 30000 }, async () => {
  const tag = Date.now() % 100000;
  const poll = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(ok(), what);
  };
  const account = `dn-a${tag}`;
  const a = await connect(account);
  const b = await connect(`dn-b${tag}`);
  let c: MumbleClient | undefined;
  try {
    const seen = () => b.users.get(a.session!)!;
    a.setComment(withDisplayName('', 'Free Name'));
    await poll('others get the name', () => seen().chosenName === 'Free Name');
    await poll('the server echoes it to the sender', () => a.self!.chosenName === 'Free Name');
    assert.equal(seen().name, account);
    assert.equal(seen().displayName, 'Free Name');

    c = await connect(`dn-c${tag}`);
    assert.equal(c.users.get(a.session!)!.chosenName, 'Free Name', 'someone joining later gets it');

    // Taken: the account name of someone here
    a.setComment(withDisplayName('', `DN-B${tag}`));
    await poll('a taken name keeps the account beside it', () => seen().displayName === `DN-B${tag} (${account})`);

    // Long comments arrive as a hash; the name inside needs the text
    a.setComment(withDisplayName(`<p>${'long text '.repeat(40)}</p>`, 'Long Name'));
    await poll('announced by hash', () => !!seen().commentHash && !seen().comment);
    b.requestBlob({ comments: [a.session!] });
    await poll('name read from the fetched text', () => seen().chosenName === 'Long Name');

    // The same comment again comes as the same hash: the text stays, nothing to fetch
    const text = seen().comment;
    const again = until<void>(res => b.on('message', (name, msg) => { if (name === 'UserState' && msg.session === a.session && msg.comment_hash) res(); }));
    a.setComment(text);
    await again;
    assert.equal(seen().comment, text, 'the same hash keeps the text');

    a.setComment('');
    await poll('removed', () => seen().chosenName === '' && seen().displayName === '');
    assert.equal(seen().commentHash, null, 'an emptied comment leaves nothing to fetch');
  } finally {
    for (const x of [a, b, c]) x?.disconnect();
  }
});

test('others see the pings a client reports, with and without UDP', { skip: !target }, async () => {
  const viewer = await connect('pingview' + Date.now() % 1000);
  const tcp = await connect('pingtcp' + Date.now() % 1000);
  const udp = await connectUdp('pingudp' + Date.now() % 1000);
  try {
    // An average goes out with the ping after the one it was measured with
    await new Promise(r => setTimeout(r, 11_000));
    const stats = (session: number) => until<any>(res => {
      viewer.on('userStats', s => { if (s.session === session) res(s); });
      viewer.requestUserStats(session);
    });
    const a = await stats(tcp.session!), b = await stats(udp.session!);
    assert.ok(a.tcp_packets > 0, 'TCP pings of the client without UDP');
    assert.ok(!a.udp_packets);
    assert.ok(!a.from_client?.good, 'no UDP, so no packet counts');
    assert.ok(b.tcp_packets > 0 && b.udp_packets > 0);
    assert.ok(b.from_client.good > 0);
  } finally {
    viewer.disconnect(); tcp.disconnect(); udp.disconnect();
  }
});
