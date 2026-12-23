import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchPopup } from '../src/lib/popup-watch.ts';

// Just what watchPopup reads of a window and its content
function popup() {
  const doc = {};
  const w = { closed: false, document: doc as unknown };
  const content = { ownerDocument: doc, isConnected: true };
  return { w, content, watch: (lost: () => void, signal = new AbortController().signal) =>
    watchPopup(w as unknown as Window, content as unknown as HTMLElement, lost, signal) };
}

test('a window that keeps its content is left alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = popup();
  let lost = 0;
  p.watch(() => lost++);
  t.mock.timers.tick(10_000);
  assert.equal(lost, 0);
});

test('a window whose page was replaced is reported once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = popup();
  let lost = 0;
  p.watch(() => lost++);
  t.mock.timers.tick(200);
  assert.equal(lost, 0);
  p.w.document = {};
  t.mock.timers.tick(10_000);
  assert.equal(lost, 1);
});

test('content taken out of the page counts as lost', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = popup();
  let lost = 0;
  p.watch(() => lost++);
  p.content.isConnected = false;
  t.mock.timers.tick(100);
  assert.equal(lost, 1);
});

test('a page of another origin counts as lost', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = popup();
  Object.defineProperty(p.w, 'document', { get() { throw new Error('SecurityError'); } });
  let lost = 0;
  p.watch(() => lost++);
  t.mock.timers.tick(100);
  assert.equal(lost, 1);
});

test('a closed window or a stopped watch reports nothing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const closed = popup();
  let lost = 0;
  closed.watch(() => lost++);
  closed.w.closed = true;
  closed.w.document = {};

  const stopped = popup();
  const stop = new AbortController();
  stopped.watch(() => lost++, stop.signal);
  stop.abort();
  stopped.w.document = {};

  t.mock.timers.tick(10_000);
  assert.equal(lost, 0);
});
