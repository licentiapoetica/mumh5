import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { options as electronOptions } from './build-electron.mjs';

// Writes the npm part of THIRD_PARTY_NOTICES.md: the full license text of every package that ends up in
// the app. The file ships with the desktop app, where node_modules is gone, so the texts have to be in it.
// esbuild finds the packages: every file in src/ is an entry (so workers and worklets count), .svelte files
// by their scripts plus the Svelte runtime the compiler imports, and the Electron entries as
// scripts/build-electron.mjs bundles them. Packages kept external there ship as node_modules with their
// dependencies. `--check` only compares.

const START = '<!-- npm-notices:start -->';
const END = '<!-- npm-notices:end -->';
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
// What compiled components import besides their own scripts.
const SVELTE_RUNTIME = "import 'svelte/internal/client';\nimport 'svelte/internal/disclose-version';\n";
const ASSETS = ['.css', '.wasm', '.zip', '.bin', '.png', '.svg', '.woff', '.woff2', '.ttf', '.json'];

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(ts|js|mjs|svelte)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) yield path;
  }
}

// Only what is bundled matters here, so a component is its script blocks.
const svelteScripts = {
  name: 'svelte-scripts',
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const code = readFileSync(path, 'utf8');
      const scripts = [...code.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
      return { contents: `${SVELTE_RUNTIME}${scripts}\nexport default {};\n`, loader: 'ts', resolveDir: dirname(path) };
    });
  }
};

// Vite's ?url, ?raw and ?worker&url give a string; the file itself still ships, so the stub imports it.
const queries = {
  name: 'queries',
  setup(build) {
    build.onResolve({ filter: /\?[\w&]+$/ }, async args => {
      const result = await build.resolve(args.path.replace(/\?[\w&]+$/, ''), { kind: args.kind, resolveDir: args.resolveDir });
      return result.errors.length ? { errors: result.errors } : { path: result.path, namespace: 'query' };
    });
    build.onLoad({ filter: /.*/, namespace: 'query' }, ({ path }) => ({
      contents: `import ${JSON.stringify(path)};\nexport default '';\n`,
      loader: 'js',
      resolveDir: dirname(path)
    }));
  }
};

function packagesIn(metafile, root) {
  const names = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    // Namespaced inputs: our ?url stubs (the file they import is listed too) and (disabled): browser stubs.
    if (/^[^/\\]+:/.test(input)) continue;
    const path = input.replace(/\\/g, '/');
    const at = path.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const rest = path.slice(at + 'node_modules/'.length).split('/');
    names.add(join(root, path.slice(0, at), 'node_modules', ...rest.slice(0, rest[0].startsWith('@') ? 2 : 1)));
  }
  return names;
}

async function bundledPackages(root) {
  const loader = Object.fromEntries(ASSETS.map(ext => [ext, 'empty']));
  const common = { absWorkingDir: root, bundle: true, write: false, metafile: true, logLevel: 'silent', loader, outdir: 'notices-out' };
  const renderer = await esbuild.build({
    ...common,
    entryPoints: [...files(join(root, 'src'))],
    platform: 'browser',
    format: 'esm',
    conditions: ['svelte', 'browser'],
    plugins: [svelteScripts, queries]
  });
  const main = await esbuild.build({ ...electronOptions, ...common, sourcemap: false });
  return { dirs: new Set([...packagesIn(renderer.metafile, root), ...packagesIn(main.metafile, root)]), external: electronOptions.external };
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

export async function collect(root) {
  const { dirs, external } = await bundledPackages(root);
  const missing = [];
  // External packages ship as node_modules with their dependencies.
  const queue = external.filter(name => !SKIP.has(name)).map(name => ({ name, from: root }));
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
      process.exit(1);
    }
  } else if (next !== current) {
    writeFileSync(path, next);
    console.log('THIRD_PARTY_NOTICES.md updated');
  }
}
