import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, transformSync } from 'esbuild';
import { compileModule } from 'svelte/compiler';
import { MUMCORD_PEER, relayPorts } from '../src/core/mumpeer-signal.ts';
import type { MumpeerSession as MumpeerType } from '../src/lib/mumpeer.svelte.ts';
import type { RelayTransport } from '../src/core/transport.ts';

// The real mumpeer session, with settings and texts replaced
const sessionPath = new URL('../src/lib/mumpeer.svelte.ts', import.meta.url).pathname;
const result = await build({
  stdin: { contents: `export * from ${JSON.stringify(sessionPath)}; export { store } from 'test:stubs';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{
    name: 'mumpeer-test',
    setup(b) {
      b.onResolve({ filter: /^test:stubs$/ }, () => ({ path: 'stubs', namespace: 'stub' }));
      b.onResolve({ filter: /^\.\// }, args => args.importer === sessionPath ? { path: 'stubs', namespace: 'stub' } : undefined);
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `
        export const t = key => key;
        export const store = { settings: { screenShareRoute: 'automatic', fileLink: 'relay' }, mumpeerPins: {}, setMumpeerPin(key, pin) { this.mumpeerPins[key] = pin; } };
      ` }));
      b.onLoad({ filter: /mumpeer\.svelte\.ts$/ }, args => ({
        contents: compileModule(transformSync(readFileSync(args.path, 'utf8'), { loader: 'ts', target: 'esnext' }).code, { filename: args.path, generate: 'server' }).js.code
      }));
    }
  }]
});
const { MumpeerSession, store } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`) as {
  MumpeerSession: new (session: unknown) => MumpeerType;
  store: { settings: { screenShareRoute: string } };
};

test('a relay on a port that is not allowed is no route, and says which port', t => {
  const user = (session: number, hash: string) => ({ session, hash: hash.repeat(20), userId: session, channelId: 0 });
  const users = new Map([user(1, 'aa'), user(2, 'bb'), user(9, 'cc')].map(u => [u.session, u]));
  const client = { session: 1, self: users.get(1), users, synced: true, serverVersionNum: 0x010500, sendPluginData() {} };
  let added = '', dialed = 0;
  const transport: RelayTransport = {
    relayPortAllowed: port => relayPorts(added).includes(port),
    relayOpen: async () => { dialed++; }, relayTurn: async () => { throw new Error('unused'); },
    relayCloseLane() {}, relayClose() {}, onRelayClose: () => () => {}
  };
  const open = (tcp: number, over: Partial<RelayTransport> = {}) => {
    const s = new MumpeerSession({ server: { host: 'voice.example', port: 64738 }, client });
    t.after(() => s.close());
    s.attach({ ...transport, ...over });
    s.hello();
    s.receive(9, MUMCORD_PEER, new TextEncoder().encode(JSON.stringify({ v: 1, t: 'relay', host: 'voice.example', tcp, fp: 'cd'.repeat(32), state: 'up', seq: 1 })));
    return s;
  };
  assert.ok(open(443).capability(2), 'the default port');

  // No capability is what makes share, file and media routes take their other way
  const s = open(8443);
  const refused = 'Relay port 8443 is not allowed';
  assert.equal(s.capability(2), '');
  assert.equal(s.capability(2, 'file'), '');
  assert.deepEqual([s.status, s.fileStatus, s.fileBlocked(2), s.refusal], [refused, refused, refused, refused]);
  assert.throws(() => s.acquire(2, '0'.repeat(16), 1, () => {}), new RegExp(refused));
  store.settings.screenShareRoute = 'relay-only';
  assert.equal(s.refusal, refused);
  store.settings.screenShareRoute = 'automatic';

  added = '8443';
  assert.ok(s.capability(2), 'applies to the relay already announced');
  assert.equal(s.status, 'Available · voice.example');
  added = '';
  assert.ok(open(8443, { relayPortAllowed: undefined }).capability(2), 'the web proxy decides by itself');
  assert.equal(dialed, 0);
});
