import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// THIRD_PARTY_NOTICES.md ships with the app and must hold the license of every package it bundles.
test('THIRD_PARTY_NOTICES.md lists the licenses of the packages the app ships', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const run = spawnSync(process.execPath, ['scripts/gen-notices.mjs', '--check'], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr || run.stdout);
});

test('the notices name the packages that run in the app', async () => {
  const { collect } = await import('../scripts/gen-notices.mjs');
  const names = (await collect(fileURLToPath(new URL('../', import.meta.url)))).map(e => e.name);
  for (const name of ['svelte', 'gifenc', 'postcss', 'electron-updater', 'x11', 'pdfjs-dist', '@evan/opus']) assert.ok(names.includes(name), name);
  assert.ok(!names.includes('electron'), 'Electron ships its own license files');
  assert.ok(!names.includes('vite'), 'build tools are not shipped');
});
