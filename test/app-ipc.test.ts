import test from 'node:test';
import assert from 'node:assert/strict';
import { appIpc, PopupGate } from '../electron/app-ipc.ts';

test('only the main frame of the app page reaches the main process', () => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const add = (channel: string, fn: any) => { handlers.set(channel, fn); };
  const mainFrame = {}, page = { mainFrame }, other = { mainFrame: {} };
  const heard: string[] = [];
  const ipc = appIpc({ handle: add, on: add } as any, () => page as any);
  ipc.handle('ask', (_e, v) => `got ${v}`);
  ipc.handle('keep', (_e, v) => `kept ${v}`, true);
  ipc.on('tell', (e, v) => { heard.push(v); e.returnValue = true; });
  ipc.on('save', (e, v) => { heard.push(v); e.returnValue = true; }, true);
  const ask = (e: object) => handlers.get('ask')!(e, 1);
  const tell = (e: any, channel = 'tell') => { handlers.get(channel)!(e, 'x'); return e.returnValue; };

  assert.equal(ask({ sender: page, senderFrame: mainFrame }), 'got 1');
  // The last save of a page that is unloading
  assert.equal(tell({ sender: page, senderFrame: null }, 'save'), true);
  assert.equal(handlers.get('keep')!({ sender: page, senderFrame: null }, 1), 'kept 1');
  assert.equal(heard.length, 1);
  for (const e of [{ sender: page, senderFrame: null }, { sender: page, senderFrame: {} }, { sender: other, senderFrame: other.mainFrame }]) {
    assert.throws(() => ask(e), /Not allowed/);
    assert.equal(tell({ ...e }), null);
    if (e.senderFrame) assert.equal(tell({ ...e }, 'save'), null);
  }
  assert.equal(heard.length, 1);
});

test('a window opens only when it was announced, once and soon after', () => {
  const gate = new PopupGate();
  assert.equal(gate.take('mumh5-settings'), false);
  gate.expect('mumh5-settings', 0);
  assert.equal(gate.take('mumh5-roles', 1), false);
  assert.equal(gate.take('mumh5-settings', 1), true);
  assert.equal(gate.take('mumh5-settings', 2), false);
  gate.expect('mumh5-settings', 0);
  assert.equal(gate.take('mumh5-settings', 5000), false);
});
