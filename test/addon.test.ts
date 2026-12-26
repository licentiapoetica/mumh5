import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AddonStore } from '../electron/addons.ts';
import { accepts, ADDON_LIMIT, ADDON_PAGE, addonPolicy, parseAddon, readMessage, titleAddress } from '../src/core/addon.ts';

const file = (fields: object = {}, body = 'run()') => `/* mumh5-addon\n${JSON.stringify({ api: 1, id: 'test', name: 'Test', version: '1.0', ...fields })}\n*/\n${body}`;

test('manifests', () => {
  assert.deepEqual(parseAddon(file()), { id: 'test', name: 'Test', version: '1.0', description: '', hosts: [], accepts: [], links: [], visible: false });
  const links = [{ text: 'Terms', url: 'https://example.com/terms' }];
  const full = parseAddon(file({ description: 'Does it', hosts: ['www.example.com'], accepts: ['example.com'], links, visible: true }));
  assert.deepEqual([full?.hosts, full?.links, full?.visible], [['www.example.com'], links, true]);
  assert.ok(parseAddon(readFileSync(new URL('../docs/example.mumh5-addon.js', import.meta.url), 'utf8')));
  for (const bad of ['', 'x()', '/* mumh5-addon null */', '/* mumh5-addon { */', `x();${file()}`, file({}, ' '.repeat(ADDON_LIMIT)), file({ api: 2 }), file({ id: '../a' }), file({ id: 'A' }), file({ id: 'radio' }), file({ name: '' }), file({ version: 1 }),
    file({ hosts: 'example.com' }), file({ hosts: ['*'] }), file({ hosts: ["a.example; script-src *"] }), file({ hosts: ['https://example.com'] }), file({ links: [{ text: 'x', url: 'javascript:alert(1)' }] }), file({ visible: 'yes' })]) assert.equal(parseAddon(bad), null, bad.slice(0, 120));
});

test('the address of a title', () => {
  const read = (address: unknown) => parseAddon(file({ accepts: ['example.com'], address }));
  assert.equal(titleAddress(read('https://www.example.com/watch?v={key}')!, 'a/b&c$&'), 'https://www.example.com/watch?v=a%2Fb%26c%24%26');
  assert.equal(titleAddress(parseAddon(file())!, 'a'), undefined);
  assert.equal(titleAddress(undefined, 'a'), undefined);
  for (const bad of ['https://example.com/', 'http://example.com/{key}', 'https://{key}.example.com/', 'https://example.com{key}/', 'https://other.example/{key}', 'https://example.com@other.example/{key}', 'javascript:alert({key})', '', 1, null]) assert.equal(read(bad), null, String(bad));
});

test('the page may only reach what the manifest names', () => {
  assert.match(addonPolicy({ hosts: ['a.example', 'b.example'] }), /connect-src https:\/\/a\.example https:\/\/b\.example; frame-src https:\/\/a\.example https:\/\/b\.example;/);
  assert.match(addonPolicy({ hosts: [] }), /default-src 'none'.*connect-src 'none'; frame-src 'none'/);
  // The web gateway has a copy
  const rust = readFileSync(new URL('../crates/web/src/addons.rs', import.meta.url), 'utf8');
  assert.ok(rust.includes(JSON.stringify(ADDON_PAGE)), 'the same page');
  for (const part of addonPolicy({ hosts: [] }).split('; ').filter(p => !/^(connect|frame|img|media)-src/.test(p))) assert.ok(rust.includes(part), part);
});

test('whose links are whose', () => {
  const a = { accepts: ['example.com'] };
  for (const url of ['https://example.com/x', 'http://music.example.com/x?y']) assert.equal(accepts(a, url), true, url);
  for (const url of ['https://notexample.com/x', 'https://example.com.evil.example/', 'ftp://example.com/', 'example.com', '']) assert.equal(accepts(a, url), false, url);
});

test('messages of an add-on are checked', () => {
  assert.deepEqual(readMessage({ type: 'state', item: 'a', state: 'playing', time: 1, duration: -5, busy: 1 }), { type: 'state', item: 'a', state: 'playing', time: 1, duration: undefined, live: false, busy: false });
  const found = readMessage({ type: 'found', n: 1, titles: [{ key: 'a b', title: 'x' }, { key: 'ok', title: ' A\nB ' }, null, { key: 'ok' }] });
  assert.deepEqual(found, { type: 'found', n: 1, titles: [{ key: 'ok', title: 'A B', artist: '', kind: 'video', live: false }] });
  for (const bad of [null, 'x', {}, { type: 'state', item: 'a', state: 'other', time: 1 }, { type: 'state', item: 'a', state: 'playing', time: NaN }, { type: 'failed' }, { type: 'found' }]) assert.equal(readMessage(bad), null);
});

test('files on this device and their pages', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mumh5-addons-'));
  try {
    const store = new AddonStore(dir), at = (p: string) => store.serve(`mumh5-addon://${p}`);
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.add('nothing'), null);
    assert.equal(await store.add(file({}, 'not a script (')), null);
    assert.equal((await store.add(file({ hosts: ['a.example'] })))?.version, '1.0');
    await store.add(file({ version: '1.1', hosts: ['b.example'] }));
    writeFileSync(path.join(dir, 'addons', 'addon-other.js'), file());
    assert.deepEqual((await store.list()).map(a => [a.id, a.version]), [['test', '1.1']], 'a file under the name of another is none');
    const page = await at('test/?v=1.1');
    assert.equal(await page.text(), ADDON_PAGE);
    assert.match(page.headers.get('content-security-policy')!, /b\.example/);
    assert.match(await (await at('test/addon.js')).text(), /run\(\)/);
    for (const p of ['test/other', 'missing/', '../test/']) assert.equal((await at(p)).status, 404, p);
    await store.remove('../addons/addon-test');
    await store.remove('test');
    assert.deepEqual(readdirSync(path.join(dir, 'addons')), ['addon-other.js']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
