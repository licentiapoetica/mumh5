import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { build } from 'vite';
import { options as electronOptions } from './build-electron.mjs';

// Writes the npm part of THIRD_PARTY_NOTICES.md: the full license text of every package that ends up in
// the app. The file ships with the desktop app, where node_modules is gone, so the texts have to be in it.
// The renderer's packages come from Vite's own license list (build.license, from a build that writes
// nothing); the Electron main and preload packages from esbuild bundling them as
// scripts/build-electron.mjs does. Packages kept external there ship as node_modules with their
// dependencies. Release builds run this before packaging; `--check` only compares.

const START = '<!-- npm-notices:start -->';
const END = '<!-- npm-notices:end -->';
// Exit code of --check for an outdated file; CI only warns on it. Real errors exit with 1.
const STALE = 2;
// Electron puts its own and Chromium's license files beside the executable.
const SKIP = new Set(['electron']);
const OWN_TEXTS = fileURLToPath(new URL('./notices/', import.meta.url));
// Texts a package compiles in or forgot to ship, kept in scripts/notices/.
const EXTRA = { '@evan/opus': [{ title: 'libopus, compiled into its opus.wasm', file: 'libopus.txt' }] };
const MISSING = { x11: 'x11.txt' };
// Packages with no license text anywhere upstream: what they do state.
const UNTEXTED = {
  'lazy-val': 'MIT according to its package.json, author Vladimir Krivosheev. Neither the package nor its repository includes a license text.'
};

// The web build bundles the same packages (checked when this was written), so the desktop one stands for both.
async function rendererPackages(root) {
  const fileName = 'licenses.json';
  const result = await build({ root, logLevel: 'error', build: { write: false, emptyOutDir: false, license: { fileName } } });
  const file = (Array.isArray(result) ? result : [result]).flatMap(r => r.output).find(f => f.fileName === fileName);
  if (!file) throw new Error('Vite wrote no license list');
  return JSON.parse(file.source);
}

async function mainPackageDirs(root) {
  const { metafile } = await esbuild.build({ ...electronOptions, absWorkingDir: root, write: false, metafile: true, sourcemap: false, logLevel: 'silent' });
  const dirs = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const path = input.replace(/\\/g, '/');
    const at = path.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const rest = path.slice(at + 'node_modules/'.length).split('/');
    dirs.add(join(root, path.slice(0, at), 'node_modules', ...rest.slice(0, rest[0].startsWith('@') ? 2 : 1)));
  }
  return dirs;
}

function findPackage(name, from, root) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === root || dirname(dir) === dir) return null;
  }
}

function licenseOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map(l => l.type ?? l).join(' OR ');
  return 'unknown';
}

function repositoryOf(pkg) {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!url) return pkg.homepage ?? null;
  if (/^[\w.-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url}`;
  return url.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://')
    .replace(/^git@github\.com:/, 'https://github.com/').replace(/^github:/, 'https://github.com/').replace(/\.git$/, '');
}

function licenseTexts(dir, name) {
  const found = readdirSync(dir)
    .filter(f => /^(licen[cs]e|copying)([.-].*)?$/i.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map(f => readFileSync(join(dir, f), 'utf8'));
  if (found.length) return found;
  if (MISSING[name]) return [readFileSync(join(OWN_TEXTS, MISSING[name]), 'utf8')];
  return [];
}

function fence(text) {
  let ticks = '```';
  while (text.includes(ticks)) ticks += '`';
  return `${ticks}\n${text.replace(/\s+$/, '')}\n${ticks}`;
}

export async function collect(cwd) {
  const root = resolve(cwd);
  const dirs = await mainPackageDirs(root);
  // Vite's entries are matched to their installed copy, so both halves read texts the same way.
  const fromVite = [];
  for (const entry of await rendererPackages(root)) {
    const dir = findPackage(entry.name, root, root);
    if (dir && JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version === entry.version) dirs.add(dir);
    else fromVite.push(entry);
  }
  const missing = [];
  // External packages ship as node_modules with their dependencies.
  const queue = electronOptions.external.filter(name => !SKIP.has(name)).map(name => ({ name, from: root }));
  while (queue.length) {
    const { name, from } = queue.shift();
    const dir = findPackage(name, from, root);
    if (!dir) { missing.push(name); continue; }
    if (dirs.has(dir)) continue;
    dirs.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const dep of Object.keys(pkg.dependencies ?? {})) if (!pkg.optionalDependencies?.[dep]) queue.push({ name: dep, from: dir });
  }
  if (missing.length) throw new Error(`Not installed: ${[...new Set(missing)].join(', ')} (run npm ci)`);

  const seen = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    if (!SKIP.has(pkg.name)) seen.set(dir, pkg);
  }

  // One entry per name; several installed versions only differ when their texts do.
  const byName = new Map();
  for (const e of fromVite) {
    if (!e.text && !MISSING[e.name] && !UNTEXTED[e.name]) throw new Error(`${e.name} has no license file; add its upstream text to scripts/notices/ and MISSING`);
    const text = e.text ?? (MISSING[e.name] ? readFileSync(join(OWN_TEXTS, MISSING[e.name]), 'utf8') : null);
    byName.set(e.name, { name: e.name, license: e.identifier ?? 'unknown', url: null, texts: text ? [text] : [] });
  }
  for (const [dir, pkg] of seen) {
    const texts = licenseTexts(dir, pkg.name);
    if (!texts.length && !UNTEXTED[pkg.name]) {
      throw new Error(`${pkg.name} has no license file; add its upstream text to scripts/notices/ and MISSING`);
    }
    const entry = byName.get(pkg.name) ?? { name: pkg.name, license: licenseOf(pkg), url: repositoryOf(pkg), texts: [] };
    for (const text of texts) if (!entry.texts.includes(text)) entry.texts.push(text);
    byName.set(pkg.name, entry);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function render(entries) {
  const lines = [
    START,
    '<!-- Generated by scripts/gen-notices.mjs (npm run notices). Do not edit by hand. -->',
    '',
    'Packages bundled into the app, or shipped with it as node_modules, and the packages they bring along.',
    ''
  ];
  for (const e of entries) {
    lines.push(`### ${e.name}`, '', `${e.license}${e.url ? `, ${e.url}` : ''}`, '');
    if (UNTEXTED[e.name]) lines.push(UNTEXTED[e.name], '');
    for (const text of e.texts) lines.push(fence(text), '');
    for (const extra of EXTRA[e.name] ?? []) {
      lines.push(`Includes ${extra.title}:`, '', fence(readFileSync(join(OWN_TEXTS, extra.file), 'utf8')), '');
    }
  }
  lines.push(END);
  return lines.join('\n');
}

export function update(document, section) {
  const start = document.indexOf(START);
  const end = document.indexOf(END);
  if (start < 0 || end < start) throw new Error(`THIRD_PARTY_NOTICES.md needs the ${START} and ${END} markers`);
  return document.slice(0, start) + section + document.slice(end + END.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const path = join(root, 'THIRD_PARTY_NOTICES.md');
  const current = readFileSync(path, 'utf8');
  const next = update(current, render(await collect(root)));
  if (process.argv.includes('--check')) {
    if (next !== current) {
      console.error('THIRD_PARTY_NOTICES.md is out of date: run npm run notices');
      process.exit(STALE);
    }
  } else if (next !== current) {
    writeFileSync(path, next);
    console.log('THIRD_PARTY_NOTICES.md updated');
  }
}
