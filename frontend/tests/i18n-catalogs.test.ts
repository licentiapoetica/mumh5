import { test } from 'bun:test';
import assert from './assert.ts';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../src/locales/en.ts';
import { de } from '../src/locales/de.ts';

const catalogs: Record<string, Record<string, string>> = { de };
const base = (k: string) => k.replace(/#\w+$/, '');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'locales' ? [] : sources(p);
    return /\.(svelte|ts)$/.test(f) && !/i18n(\.svelte)?\.ts$/.test(f) ? [readFileSync(p, 'utf8')] : [];
  });
}
const used = new Set<string>();
for (const text of sources(join(import.meta.dir, '../src'))) for (const m of text.matchAll(/\btn?\(\s*'([\w.]+)'/g)) used.add(m[1]);

test('every key the code uses is in English', () => {
  assert.deepEqual([...used].filter(k => !(k in en)), []);
});

test('English has no keys the code does not use', () => {
  assert.deepEqual(Object.keys(en).filter(k => !used.has(base(k))), []);
});

test('every built-in color scheme has a name and a note', () => {
  const schemes = ['src/lib/settings.svelte.ts', 'src/lib/themes-generated.ts']
    .flatMap(f => [...readFileSync(f, 'utf8').matchAll(/\{ id: '([\w-]+)', name: '/g)].map(m => m[1]));
  assert.ok(schemes.length > 50);
  assert.deepEqual(schemes.filter(id => !(`theme.${id}` in en) || !(`themeNote.${id}` in en)), []);
});

const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
for (const [lang, cat] of Object.entries(catalogs)) {
  test(`${lang}: only known keys, same placeholders`, () => {
    for (const [k, v] of Object.entries(cat)) {
      assert.ok(k in en, `${k} is not in English`);
      // Plural forms may drop {n} ("one" often reads "a file"), so only plain entries must match
      if (!k.includes('#')) assert.equal(holes(v), holes(en[k as keyof typeof en]), k);
    }
  });
}

test('translation coverage', () => {
  for (const [lang, cat] of Object.entries(catalogs)) {
    const missing = Object.keys(en).filter(k => !(k in cat));
    console.log(`${lang}: ${Object.keys(en).length - missing.length}/${Object.keys(en).length}${missing.length ? `, missing ${missing.join(', ')}` : ''}`);
  }
});
