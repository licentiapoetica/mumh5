import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installTarGz, tarInstallDir } from '../electron/tar-install.ts';

const linux = path.join(import.meta.dirname, '..', 'build', 'linux');

// A .tar.gz laid out like electron-builder's, with the real install.sh and uninstall.sh
function archive(root: string, version: string, withInstaller = true): string {
  const name = `mumh5-${version}-linux-x64`;
  const dir = path.join(root, 'src', name);
  mkdirSync(path.join(dir, 'resources'), { recursive: true });
  writeFileSync(path.join(dir, 'mumh5'), `#!/bin/sh\necho ${version}\n`);
  chmodSync(path.join(dir, 'mumh5'), 0o755);
  writeFileSync(path.join(dir, 'resources', 'version'), version);
  writeFileSync(path.join(dir, 'mumh5.png'), '');
  if (withInstaller) for (const f of ['install.sh', 'uninstall.sh']) copyFileSync(path.join(linux, f), path.join(dir, f));
  const file = path.join(root, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', file, '-C', path.join(root, 'src'), name]);
  rmSync(path.join(root, 'src'), { recursive: true });
  return file;
}

test('a user install made by install.sh updates itself from a newer .tar.gz', { skip: process.platform !== 'linux' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'mumh5-tar-'));
  try {
    const home = path.join(root, 'home');
    mkdirSync(home);
    const { XDG_DATA_HOME: _, ...rest } = process.env;
    const env = { ...rest, HOME: home };
    const appDir = path.join(home, '.local', 'share', 'mumh5');
    const exec = path.join(appDir, 'mumh5');
    const uid = process.getuid?.() ?? 1000;

    assert.equal(tarInstallDir(exec, env, uid), null, 'nothing installed yet');
    installTarGz(archive(root, '1.0.0'), appDir, path.join(root, 'work'), env);
    assert.equal(execFileSync(exec, { encoding: 'utf8' }).trim(), '1.0.0');
    assert.equal(tarInstallDir(exec, env, uid), appDir);
    assert.equal(tarInstallDir(exec, env, 0), null, 'never as root');
    assert.equal(tarInstallDir(exec, { ...env, XDG_DATA_HOME: path.join(root, 'elsewhere') }, uid), null, 'install.sh would write elsewhere');
    assert.equal(tarInstallDir(path.join(root, 'mumh5-1.0.0-linux-x64', 'mumh5'), env, uid), null, 'an unpacked folder');

    const next = archive(root, '2.0.0');
    installTarGz(next, appDir, path.join(root, 'work'), env);
    assert.equal(execFileSync(exec, { encoding: 'utf8' }).trim(), '2.0.0');
    assert.equal(readFileSync(path.join(appDir, '.mumh5-install'), 'utf8').trim(), 'user');
    assert.ok(existsSync(path.join(appDir, 'uninstall.sh')));
    assert.ok(!existsSync(path.join(appDir, 'install.sh')));
    assert.match(readFileSync(path.join(home, '.local', 'bin', 'mumh5'), 'utf8'), new RegExp(`exec "${exec}"`));
    assert.ok(existsSync(path.join(home, '.local', 'share', 'applications', 'mumh5.desktop')));
    assert.equal(readFileSync(path.join(appDir, '.snapshot-sha256'), 'utf8').trim(), createHash('sha256').update(readFileSync(next)).digest('hex'));
    assert.ok(!existsSync(path.join(root, 'work')), 'the unpacked copy is removed');

    assert.throws(() => installTarGz(archive(root, '3.0.0', false), appDir, path.join(root, 'work'), env), /no install\.sh/);
    assert.equal(execFileSync(exec, { encoding: 'utf8' }).trim(), '2.0.0', 'a bad archive changes nothing');

    writeFileSync(path.join(appDir, '.mumh5-install'), 'system\n');
    assert.equal(tarInstallDir(exec, env, uid), null, 'the copy for everyone');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
