import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import tls from 'node:tls';
import { test } from 'node:test';
import { generateIdentity } from '../electron/identity.ts';
import { relayPorts } from '../src/core/mumpeer-signal.ts';
import { MumpeerLink, loopbackLanes } from '../electron/mumpeer.ts';

test('mumpeer sends no bind credential to a mismatched certificate or ALPN', async t => {
  const serverIdentity = generateIdentity('Relay');
  const client = generateIdentity('Client');
  const fingerprint = new X509Certificate(serverIdentity.certPem).fingerprint256.replaceAll(':', '').toLowerCase();
  for (const [pin, protocols] of [['00'.repeat(32), ['mumpeer/1']], [fingerprint, undefined]] as const) {
    let bytes = 0;
    const server = tls.createServer({
      cert: serverIdentity.certPem, key: serverIdentity.keyPem, requestCert: true, rejectUnauthorized: false,
      minVersion: 'TLSv1.3', ALPNProtocols: protocols && [...protocols]
    }, socket => socket.on('data', data => { bytes += data.length; }));
    t.after(() => server.close());
    const listening = once(server.listen(0, '127.0.0.1'), 'listening');
    await listening;
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const link = new MumpeerLink({ host: '127.0.0.1', tcp: address.port, fp: pin }, 'A'.repeat(43), client.certPem, client.keyPem, () => {}, { lanes: loopbackLanes, ports: [address.port] });
    await assert.rejects(link.ready, /certificate or protocol did not match/);
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    assert.equal(bytes, 0);
  }
});

test('mumpeer ignores unknown control messages after ready and still closes on invalid ones', async t => {
  const relay = generateIdentity('Relay');
  const client = generateIdentity('Client');
  const fp = new X509Certificate(relay.certPem).fingerprint256.replaceAll(':', '').toLowerCase();
  const frame = (type: number, body: string) => Buffer.concat([Buffer.from([type, body.length >> 8, body.length & 255]), Buffer.from(body)]);
  const ready = '{"v":1,"t":"ready"}';
  const unknown = '{"v":1,"t":"notice","text":"later"}';
  // What the relay sends after the bind, and why the link must end. Every case but the last
  // sends the unknown message after ready first.
  const cases: [string[], RegExp][] = [
    [[ready, unknown, '{"v":1,"t":"error","code":"bot_gone"}'], /refused the link \(bot_gone\)/],
    [[ready, unknown, ready], /Invalid mumpeer control/],
    [[ready, unknown, '{"v":2,"t":"notice"}'], /Invalid mumpeer control/],
    [[ready, unknown, '{"v":1}'], /Invalid mumpeer control/],
    [[ready, unknown, 'not json'], /Invalid mumpeer control/],
    [[unknown], /Invalid mumpeer control/]
  ];
  for (const [messages, expected] of cases) {
    const server = tls.createServer({
      cert: relay.certPem, key: relay.keyPem, requestCert: true, rejectUnauthorized: false,
      minVersion: 'TLSv1.3', ALPNProtocols: ['mumpeer/1']
    }, socket => {
      socket.on('error', () => {});
      socket.once('data', () => { for (const message of messages) socket.write(frame(0, message)); });
    });
    t.after(() => server.close());
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const reason = await new Promise<string>(resolve => {
      const link = new MumpeerLink({ host: '127.0.0.1', tcp: address.port, fp }, 'A'.repeat(43), client.certPem, client.keyPem, resolve, { lanes: loopbackLanes, ports: [address.port] });
      link.ready.catch(() => {});
    });
    assert.match(reason, expected, messages.join(' '));
    server.close();
  }
});

test('mumpeer dials only allowed ports, and opens no socket for another one', async t => {
  const relay = generateIdentity('Relay');
  const client = generateIdentity('Client');
  const fp = new X509Certificate(relay.certPem).fingerprint256.replaceAll(':', '').toLowerCase();
  let sockets = 0;
  const server = tls.createServer({ cert: relay.certPem, key: relay.keyPem, minVersion: 'TLSv1.3', ALPNProtocols: ['mumpeer/1'] }, socket => {
    socket.on('error', () => {});
    socket.once('data', () => socket.write(Buffer.concat([Buffer.from([0, 0, 19]), Buffer.from('{"v":1,"t":"ready"}')])));
  });
  server.on('connection', () => { sockets++; });
  t.after(() => server.close());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const open = (added: string) => new MumpeerLink({ host: '127.0.0.1', tcp: address.port, fp }, 'A'.repeat(43), client.certPem, client.keyPem, () => {},
    { lanes: loopbackLanes, ports: relayPorts(added) });
  // Every connect goes through here, so an attempt would show even if it never reached the server
  const connect = t.mock.method(tls, 'connect');
  for (const added of ['', '0, 65536, any', `x${address.port}`]) {
    assert.throws(() => open(added), new RegExp(`^Error: Relay port ${address.port} is not allowed$`));
  }
  assert.equal(connect.mock.callCount(), 0);
  const link = open(`0, ${address.port}`);
  await link.ready;
  link.close();
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(sockets, 1);
});
