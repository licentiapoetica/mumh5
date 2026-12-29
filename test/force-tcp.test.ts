// "Send voice over TCP only" switched off while connected: UDP must start without a reconnect
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MumbleClient } from '../src/core/client.ts';
import { MESSAGE_TYPES, createCodec, frame } from '../src/core/proto.ts';

const codec = createCodec();


test('turning TCP only off sets UDP up with the keys the server sent earlier', t => {
  const setups: unknown[][] = [];
  const transport: any = { send() {}, close() {}, onData: null, onClose: null,
    udp: { setup: (...a: unknown[]) => setups.push(a), setServerNonce() {}, clientNonce: async () => null, send() {}, onVoice: null, onState: null, onResync: null } };
  const client = new MumbleClient(codec);
  t.after(() => client.disconnect('done'));
  client.forceTcp = true;
  client.connect(transport, { username: 'x' });
  const key = new Uint8Array(16).fill(1), nonce = new Uint8Array(16).fill(2);
  transport.onData(codec.encode('CryptSetup', { key, client_nonce: nonce, server_nonce: nonce }));
  assert.equal(setups.length, 0, 'no UDP while TCP only');
  client.forceTcp = false;
  assert.equal(setups.length, 1);
  assert.deepEqual([...setups[0][0] as Uint8Array], [...key]);
});
