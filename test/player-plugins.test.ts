import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import type { WebContents } from 'electron';
import { frameScript, PlayerPluginRunner, PlayerPluginStore } from '../electron/player-plugins.ts';
import { PLAYER_FRAME } from '../src/core/youtube-embed.ts';
import { parsePlayerPlugin, PLAYER_PLUGIN_LIMIT } from '../src/core/player-plugin.ts';

/** Behaves like Electron's debugger: attaching twice throws, commands take a moment. */
class Debugger extends EventEmitter {
  attached = false;
  filtering = false;
  sent: { method: string; source?: string }[] = [];
  isAttached() { return this.attached; }
  attach() { if (this.attached) throw new Error('Debugger is already attached to the target'); this.attached = true; }
  detach() { if (!this.attached) throw new Error('No debugger attached'); this.attached = this.filtering = false; this.emit('detach', {}, 'target closed'); }
  async sendCommand(method: string, params?: { source?: string }) {
    this.sent.push({ method, source: params?.source });
    await new Promise(r => setTimeout(r, 5));
    if (!this.attached) throw new Error('No target available');
    if (method === 'Target.setAutoAttach') this.filtering = true;
  }
}
const runner = (scripts = ['one', 'two']) => {
  const debug = new Debugger();
  return { debug, run: new PlayerPluginRunner({ debugger: debug, isDestroyed: () => false } as unknown as WebContents, async () => scripts) };
};

test('asked twice at once, plugins are in place', async () => {
  const { debug, run: f } = runner();
  assert.deepEqual(await Promise.all([f.set(true), f.set(true)]), [true, true]);
  assert.equal(debug.filtering, true);
});

test('what was asked for last counts', async () => {
  const { debug, run: f } = runner();
  const first = f.set(true);
  await new Promise(r => setTimeout(r, 1));
  await Promise.all([first, f.set(false)]);
  assert.equal(debug.attached, false);
  await Promise.all([f.set(false), f.set(true)]);
  assert.equal(debug.filtering, true);
  assert.equal(debug.listenerCount('message'), 1);
  assert.equal(debug.listenerCount('detach'), 1);
});

test('detached from outside, it can be put in place again', async () => {
  const { debug, run: f } = runner();
  await f.set(true);
  debug.detach();
  assert.equal(await f.set(true), true);
  assert.equal(debug.listenerCount('message'), 1);
});

test('every plugin goes into a new frame, which then goes on', async () => {
  const { debug, run } = runner();
  await run.set(true);
  debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'x' });
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(debug.sent.filter(m => m.source).map(m => m.source), ['one', 'two']);
  assert.equal(debug.sent.at(-1)?.method, 'Runtime.runIfWaitingForDebugger');
});

test('without plugins the debugger stays away', async () => {
  const { debug, run } = runner([]);
  assert.equal(await run.set(true), false);
  assert.equal(debug.attached, false);
});

const plugin = (body: string, fields: object = {}) => `/* mumh5-player-plugin\n${JSON.stringify({ api: 1, id: 'test', name: 'Test', version: '1.0', ...fields })}\n*/\n${body}`;

test('the manifest', () => {
  assert.deepEqual(parsePlayerPlugin(plugin('x()')), { id: 'test', name: 'Test', version: '1.0', description: '', unseen: false });
  assert.equal(parsePlayerPlugin(plugin('', { unseen: true }))?.unseen, true);
  assert.equal(parsePlayerPlugin(plugin('', { description: 'Does it' }))?.description, 'Does it');
  for (const bad of ['', 'x()', '/* mumh5-player-plugin {} */', '/* mumh5-player-plugin null */', '/* mumh5-player-plugin { */', plugin('', { api: 2 }), plugin('', { id: '../x' }),
    plugin('', { id: 'A' }), plugin('', { name: '' }), plugin('', { version: 1 }), plugin('', { unseen: 'yes' }), `x();${plugin('')}`, plugin(' '.repeat(PLAYER_PLUGIN_LIMIT))]) assert.equal(parsePlayerPlugin(bad), null, bad.slice(0, 90));
});

test('a plugin runs in the frame of the channel player only, and cannot leave its function', () => {
  const ran = (hostname: string, name = PLAYER_FRAME) => { const c = vm.createContext({ location: { hostname } }); vm.runInContext(`var window = globalThis; window.name = ${JSON.stringify(name)}`, c); vm.runInContext(frameScript('globalThis.ran = true; // end')!, c); return c.ran === true; };
  assert.equal(ran('www.youtube-nocookie.com'), true);
  assert.equal(ran('www.youtube-nocookie.com', ''), false, 'a video in the chat');
  for (const host of ['example.org', 'youtube.com.example.org', 'notyoutube.com', '']) assert.equal(ran(host), false, host);
  for (const bad of ['})(); })(); outside(); (() => { (function () {', 'let x = ;', '`', '/*', 'import "x"']) assert.equal(frameScript(bad), null, bad);
});

test('files are kept, replaced and removed; broken ones are left out', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mumh5-plugins-'));
  try {
    const store = new PlayerPluginStore(dir);
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.add(plugin('let x = ;')), null);
    await store.add(plugin('first()'));
    assert.equal((await store.add(plugin('second()', { version: '2.0' })))?.version, '2.0');
    writeFileSync(path.join(dir, 'player-plugins', 'plugin-broken.js'), 'nothing');
    assert.deepEqual((await store.list()).map(p => p.version), ['2.0']);
    const scripts = await store.scripts();
    assert.ok(scripts.length === 1 && scripts[0].includes('second()'));
    await store.remove('../../x');
    await store.remove('test');
    assert.deepEqual(readdirSync(path.join(dir, 'player-plugins')), ['plugin-broken.js']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
