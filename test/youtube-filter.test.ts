import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { YouTubeFilter } from '../electron/youtube-filter.ts';

/** Behaves like Electron's debugger: attaching twice throws, commands take a moment. */
class Debugger extends EventEmitter {
  attached = false;
  filtering = false;
  isAttached() { return this.attached; }
  attach() { if (this.attached) throw new Error('Debugger is already attached to the target'); this.attached = true; }
  detach() { if (!this.attached) throw new Error('No debugger attached'); this.attached = this.filtering = false; this.emit('detach', {}, 'target closed'); }
  async sendCommand(method: string) {
    await new Promise(r => setTimeout(r, 5));
    if (!this.attached) throw new Error('No target available');
    if (method === 'Target.setAutoAttach') this.filtering = true;
  }
}
const filter = () => {
  const debug = new Debugger();
  return { debug, filter: new YouTubeFilter({ debugger: debug, isDestroyed: () => false } as unknown as WebContents) };
};

test('asked twice at once, the filter is on', async () => {
  const { debug, filter: f } = filter();
  assert.deepEqual(await Promise.all([f.set(true), f.set(true)]), [true, true]);
  assert.equal(debug.filtering, true);
});

test('what was asked for last counts', async () => {
  const { debug, filter: f } = filter();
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
  const { debug, filter: f } = filter();
  await f.set(true);
  debug.detach();
  assert.equal(await f.set(true), true);
  assert.equal(debug.listenerCount('message'), 1);
});
