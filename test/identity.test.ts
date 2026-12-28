import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { generateIdentity, identityFromP12, identityToP12 } from '../electron/identity.ts';
import { IdentityStore } from '../electron/identity-store.ts';
import { describeCert } from '../electron/certs.ts';
import { cleanCertOptions } from '../src/core/cert-options.ts';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'mumh5-id-'));

test('PKCS#12 export and import round trip', () => {
  const id = generateIdentity('roundtrip', { email: 'rt@example.com' });
  const p12 = identityToP12(id, 'hunter22', 'roundtrip');
  const back = identityFromP12(p12, 'hunter22');
  assert.equal(back.fingerprint, id.fingerprint);
  assert.throws(() => identityFromP12(p12, 'wrong'), /Wrong password/);
});

test('a new certificate holds only the name unless more was asked for', async () => {
  const store = new IdentityStore(tmp());
  const plain = await store.create('alice');
  assert.equal(plain.cert.subject, 'CN=alice');
  assert.equal(plain.cert.keyBits, 2048);
  const full = await store.create('Jörg Ж', cleanCertOptions({
    organization: ' Kübel ', unit: 'Ops', locality: 'Köln', state: '', country: 'de', email: 'j@example.com', years: 50, keyBits: 3072
  }));
  assert.equal(full.cert.subject, 'CN=Jörg Ж\nO=Kübel\nOU=Ops\nL=Köln\nC=DE\nemailAddress=j@example.com');
  assert.equal(full.cert.keyBits, 3072);
  assert.equal(new Date(full.cert.validTo).getFullYear(), new Date().getFullYear() + 50);
  const x509 = new X509Certificate(full.cert.pem);
  assert.ok(x509.verify(x509.publicKey));
});

test('names with any letters give a sound certificate and survive a backup', async () => {
  const id = generateIdentity('Jörg Ж');
  const x509 = new X509Certificate(id.certPem);
  assert.ok(x509.verify(x509.publicKey));
  assert.equal(x509.fingerprint.replaceAll(':', '').toLowerCase(), id.fingerprint);
  const back = await new IdentityStore(tmp()).importP12(identityToP12(id, 'pw', 'x'), 'pw', '');
  assert.equal(back.name, 'Jörg Ж');
  assert.equal(back.fingerprint, id.fingerprint);
});

test('certificate options: empty ones are dropped, impossible ones refused', () => {
  assert.deepEqual(cleanCertOptions(undefined), {});
  assert.deepEqual(cleanCertOptions({ organization: ' ', country: '', years: null, other: 'x' }), {});
  for (const bad of [{ country: 'DEU' }, { country: '1A' }, { organization: 'x'.repeat(65) }, { years: 0 }, { years: 51 }, { years: 1.5 }, { keyBits: 1024 }, { email: 'jörg@example.com' }])
    assert.throws(() => cleanCertOptions(bad), /Invalid certificate details/, JSON.stringify(bad));
});

test('store migrates the legacy identity and still asks for setup', async () => {
  const dir = tmp();
  const legacy = generateIdentity('legacy user');
  writeFileSync(path.join(dir, 'identity.json'), JSON.stringify(legacy));
  const store = new IdentityStore(dir);
  const { identities, setupDone } = await store.list();
  assert.equal(setupDone, false);
  assert.equal(identities.length, 1);
  assert.equal(identities[0].fingerprint, legacy.fingerprint);
  assert.equal(identities[0].name, 'legacy user');
  assert.ok(identities[0].isDefault);
  assert.equal(statSync(path.join(dir, 'identities.json')).mode & 0o077, 0, 'identities file is owner-only');
  await store.finishSetup();
  assert.equal((await new IdentityStore(dir).list()).setupDone, true);
});

test('store create, import, duplicates, default and remove', async () => {
  const store = new IdentityStore(tmp());
  const a = await store.create('alice');
  const other = generateIdentity('bob');
  const b = await store.importP12(identityToP12(other, 'pw', 'bob'), 'pw', '');
  assert.equal(b.name, 'bob');
  await assert.rejects(store.importP12(identityToP12(other, 'x', 'bob'), 'x', ''), /already stored/);
  assert.equal((await store.get()).id, a.id, 'first identity is the default');
  assert.equal((await store.get(b.id)).fingerprint, other.fingerprint);
  await store.setDefault(b.id);
  await store.remove(b.id);
  const { identities } = await store.list();
  assert.deepEqual(identities.map(i => [i.name, i.isDefault]), [['alice', true]]);
});

test('imports the desktop Mumble client certificate', async () => {
  const cfg = tmp();
  const mumble = generateIdentity('Mumble User');
  mkdirSync(path.join(cfg, 'Mumble', 'Mumble'), { recursive: true });
  const b64 = Buffer.from(identityToP12(mumble, '', 'Mumble User')).toString('base64');
  writeFileSync(path.join(cfg, 'Mumble', 'Mumble', 'mumble_settings.json'), JSON.stringify({ certificate: b64 }));
  const prev = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA, home: process.env.HOME };
  process.env.XDG_CONFIG_HOME = cfg;
  process.env.APPDATA = path.join(cfg, 'none');
  process.env.HOME = path.join(cfg, 'none');
  try {
    const store = new IdentityStore(tmp());
    assert.deepEqual(await store.findMumbleCertificate().then(f => f?.name), 'Mumble User');
    const imported = await store.importFromMumble('');
    assert.equal(imported.fingerprint, mumble.fingerprint);
  } finally {
    for (const [k, v] of Object.entries({ XDG_CONFIG_HOME: prev.xdg, APPDATA: prev.appdata, HOME: prev.home })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('a damaged store is kept aside, never written over', async () => {
  const dir = tmp(), file = path.join(dir, 'identities.json');
  await new IdentityStore(dir).create('alice');
  const cut = readFileSync(file, 'utf8').slice(0, -20);
  writeFileSync(file, cut);
  const store = new IdentityStore(dir);
  assert.deepEqual(await store.list(), { identities: [], setupDone: false });
  await store.create('bob');
  const kept = readdirSync(dir).filter(n => n.startsWith('identities.json.damaged-'));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(path.join(dir, kept[0]), 'utf8'), cut);
});

test('a store that cannot be read is an error, not an empty one', async () => {
  const dir = tmp();
  mkdirSync(path.join(dir, 'identities.json'));
  const store = new IdentityStore(dir);
  await assert.rejects(store.list(), /EISDIR/);
  // Trying again reads it anew
  rmdirSync(path.join(dir, 'identities.json'));
  assert.deepEqual(await store.list(), { identities: [], setupDone: false });
});

test('changes at the same time all reach the file', async () => {
  const dir = tmp(), store = new IdentityStore(dir);
  await Promise.all([store.create('alice'), store.create('bob'), store.finishSetup()]);
  const { identities, setupDone } = await new IdentityStore(dir).list();
  assert.deepEqual(identities.map(i => i.name).sort(), ['alice', 'bob']);
  assert.equal(setupDone, true);
  assert.deepEqual(readdirSync(dir), ['identities.json'], 'no temporary files left');
});
