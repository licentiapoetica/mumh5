import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, transformSync } from 'esbuild';
import { compileModule } from 'svelte/compiler';

// The real browser-build transport and gateway settings, with fetch and WebSocket replaced
const path = new URL('../src/lib/web.svelte.ts', import.meta.url).pathname;
const result = await build({
  entryPoints: [path], bundle: true, write: false, format: 'esm', platform: 'node', external: ['svelte', 'svelte/*'],
  define: { 'import.meta.env': '{"VITE_PROXY_URL":"https://gateway.test/"}' },
  plugins: [{
    name: 'gateway-config-test', setup(b) {
      b.onResolve({ filter: /\/(settings\.svelte|i18n\.svelte|android-shell)\.ts$/ }, () => ({ path: 'stubs', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export const store = { addDefaultServer() {} }, t = key => key, androidCanSave = () => false, androidSave = () => {};'
      }));
      b.onLoad({ filter: /\.svelte\.ts$/ }, args => ({
        contents: compileModule(transformSync(readFileSync(args.path, 'utf8'), { loader: 'ts', target: 'esnext' }).code, { filename: args.path, generate: 'server' }).js.code
      }));
    }
  }]
});
// A data: URL cannot resolve packages by name
const code = result.outputFiles[0].text;
const url = `data:text/javascript;base64,${Buffer.from(code.replace(/from\s*"(svelte[^"]*)"/g, (_, m) => `from ${JSON.stringify(import.meta.resolve(m))}`)
  .replace(/import\s*"(svelte[^"]*)"/g, (_, m) => `import ${JSON.stringify(import.meta.resolve(m))}`)).toString('base64')}`;

const gateway = { mumpeer: false, hang: false, credential: 'first', configs: 0 };
const identity = { id: 'a', name: 'a', certPem: 'c', keyPem: 'k', fingerprint: 'f', cert: {}, createdAt: '' };
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => k === 'mumh5.identities' ? JSON.stringify({ identities: [identity], defaultId: 'a', setupDone: true }) : null, setItem() {}, removeItem() {} },
  WebSocket: class { static OPEN = 1; readyState = 0; close() {} send() {} },
  fetch: async (input: string, init?: RequestInit) => {
    const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });
    if (input.endsWith('/api/relay')) return json({ port: 3478, username: 'u', credential: gateway.credential, ttl: 43200 });
    assert.ok(input.endsWith('/api/config'), input);
    gateway.configs++;
    if (gateway.hang) return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
    return json({ servers: [], any: false, mumpeer: gateway.mumpeer });
  }
});
const web = await import(url) as typeof import('../src/lib/web.svelte.ts');
const connect = async () => (await web.openWebTransport('voice.test', 64738)).relayAvailable;

test('a page that stays open follows the gateway on its next connect', async () => {
  assert.equal(await connect(), false);
  gateway.mumpeer = true;
  assert.equal(await connect(), true, 'mumpeer turned on since the page loaded');
  gateway.mumpeer = false;
  assert.equal(await connect(), false, 'and off again');
  assert.equal(gateway.configs, 3);
});

test('relay credentials from before a reconnect are not used again', async () => {
  const credential = async () => (await web.proxyIce()).at(-1)!.credential;
  assert.equal(await credential(), 'first');
  gateway.credential = 'second';
  assert.equal(await credential(), 'first', 'kept while connected');
  await connect();
  assert.equal(await credential(), 'second');
});

test('a gateway that does not answer cannot hold up a reconnect', async t => {
  gateway.mumpeer = true;
  await connect();
  gateway.hang = true;
  let asked = 0;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { asked = ms; return AbortSignal.abort(); });
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input: string, init?: RequestInit) => init?.signal?.aborted ? Promise.reject(init.signal.reason) : real(input, init));
  assert.equal(await connect(), true, 'the last known settings stand');
  assert.equal(asked, 3000);
});
