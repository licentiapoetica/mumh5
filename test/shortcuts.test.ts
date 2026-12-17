import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindingFrom, matches, format, conflicts, usable, resolve, findAction, DEFAULT_SHORTCUTS, SHORTCUT_IDS, defaultsFor } from '../src/core/shortcuts.ts';

const key = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) =>
  ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('bindingFrom orders modifiers and ignores bare modifiers', () => {
  assert.equal(bindingFrom(key('KeyM', { shiftKey: true, ctrlKey: true })), 'Ctrl+Shift+KeyM');
  assert.equal(bindingFrom(key('ControlLeft', { ctrlKey: true })), null);
  assert.equal(bindingFrom(key('')), null);
});

test('matches and findAction', () => {
  assert.ok(matches('Ctrl+KeyK', key('KeyK', { ctrlKey: true })));
  assert.ok(!matches('Ctrl+KeyK', key('KeyK', { ctrlKey: true, shiftKey: true })));
  assert.ok(!matches('', key('KeyK')));
  assert.equal(findAction(resolve(undefined), key('KeyM', { ctrlKey: true, shiftKey: true })), 'toggleMute');
  assert.equal(findAction(resolve({ toggleMute: '' }), key('KeyM', { ctrlKey: true, shiftKey: true })), null);
});

test('desktop has its own tab keys, still rebindable', () => {
  const tab = key('Tab', { ctrlKey: true });
  assert.equal(findAction(resolve(undefined), tab), null);
  assert.equal(findAction(resolve(undefined, true), tab), 'nextChatTab');
  assert.equal(findAction(resolve(undefined, true), key('Tab', { ctrlKey: true, shiftKey: true })), 'prevChatTab');
  assert.equal(findAction(resolve({ nextChatTab: '' }, true), tab), null);
  assert.equal(findAction(resolve({ nextChatTab: 'Ctrl+KeyJ' }, true), tab), null);
  assert.deepEqual(conflicts(defaultsFor(true)), []);
});

test('format', () => {
  assert.equal(format('Ctrl+Shift+KeyM'), 'Ctrl+Shift+M');
  assert.equal(format('Ctrl+Comma'), 'Ctrl+,');
  assert.equal(format('F5'), 'F5');
  assert.equal(format(''), '');
});

test('usable needs a modifier or a function key', () => {
  assert.ok(usable('Ctrl+KeyK'));
  assert.ok(usable('F9'));
  assert.ok(!usable('KeyK'));
});

test('defaults have no conflicts and are all usable', () => {
  assert.deepEqual(conflicts(DEFAULT_SHORTCUTS), []);
  for (const id of SHORTCUT_IDS) assert.ok(usable(DEFAULT_SHORTCUTS[id]), id);
});

test('conflicts finds shared bindings, ignoring unbound', () => {
  const map = resolve({ toggleDeafen: DEFAULT_SHORTCUTS.toggleMute, disconnect: '', openSettings: '' });
  assert.deepEqual(conflicts(map), [['toggleMute', 'toggleDeafen']]);
});
