import './english.ts';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCodec } from '../../src/core/proto.ts';
import { MumbleClient } from '../../src/core/client.ts';
import { TEXT_MARK } from '../../src/core/text-signal.ts';
import { openTls } from '../../electron/tls-transport.ts';
import { generateIdentity } from '../../electron/identity.ts';

const [host, port] = process.env.MUMBLE_TEST_HOST!.split(':');
const out = process.env.SHOTS_OUT!;
const root = path.resolve(import.meta.dirname, '../..');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const clients: MumbleClient[] = [];
function headless(username: string, password = ''): Promise<MumbleClient> {
  const id = generateIdentity(username);
  const client = new MumbleClient(createCodec());
  clients.push(client);
  const t: any = { onData: null, onClose: null, send: (b: any) => conn.send(b), close: () => conn.close() };
  const conn = openTls(host, Number(port), id.certPem, id.keyPem, { onSecure: () => {}, onData: c => t.onData?.(c), onClose: r => t.onClose?.(r) });
  client.connect(t, { username, password, os: 'Linux' });
  return new Promise((res, rej) => { client.on('synced', () => res(client)); client.on('close', rej); });
}
const byName = (c: MumbleClient, n: string) => [...c.channels.values()].find(x => x.name === n)!;
try {
  const admin = await headless('SuperUser', process.env.MUMBLE_SUPERUSER_PASSWORD!);
  for (const c of [...admin.channels.values()]) if (c.id !== 0 && c.parent === 0) admin.send('ChannelRemove', { channel_id: c.id });
  await wait(500);
  admin.send('ChannelState', { parent: 0, name: 'Lobby', position: 0, description: '<p>Hang out and say hi.</p>' });
  admin.send('ChannelState', { parent: 0, name: 'Gaming', position: 1, description: '<p>Game nights, Fridays at 8pm.</p>' });
  admin.send('ChannelState', { parent: 0, name: 'Music', position: 2 });
  admin.send('ChannelState', { parent: 0, name: 'dev-notes', position: 3, description: TEXT_MARK + 'Build notes and links' });
  await wait(1500);
  const lobby = byName(admin, 'Lobby').id, gaming = byName(admin, 'Gaming').id;
  const v0id = await headless('v0id'), gl1tch = await headless('gl1tch'), cipher = await headless('cipher');
  v0id.joinChannel(lobby); gl1tch.joinChannel(lobby); cipher.joinChannel(gaming);
  await wait(1000);
  const app = await electron.launch({ executablePath: electronPath as unknown as string,
    args: [root, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-'))}`, '--ozone-platform=x11', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-audio-output'],
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string> });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => localStorage.setItem('mumh5.settingsInline', '1'));
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('n3on');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Show servers' }).click();
  await page.getByTitle('Add a server').click();
  await page.getByLabel('Address').fill(host); await page.getByLabel('Port').fill(port);
  await page.getByLabel('Username').fill('n3on'); await page.getByLabel('Label').fill('Community');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await page.getByText(/Connected/).first().waitFor();
  await page.locator('.channel .name', { hasText: 'Lobby' }).click();
  await wait(800); await page.screenshot({ path: path.join(out, 'probe.png') });
  await page.locator('.channel .name', { hasText: 'Lobby' }).dblclick();
  await page.locator('.me .who span', { hasText: 'Lobby' }).waitFor();
  v0id.sendText({ channels: [lobby] }, 'anyone up for a run tonight?');
  gl1tch.sendText({ channels: [lobby] }, 'yes, after dinner. 8pm?');
  await page.locator('.msg', { hasText: '8pm' }).waitFor();
  const shot = async (name: string) => { await page.mouse.move(0, 0); await wait(600); await page.screenshot({ path: path.join(out, name + '.png') }); };
  const send = async (text: string) => { const c = page.locator('.chat .composer [contenteditable]'); await c.fill(text); await c.press('Enter'); await wait(300); };

  await page.locator('.channel .name', { hasText: 'dev-notes' }).click();
  await page.locator('.chat-tab', { hasText: 'dev-notes' }).waitFor();
  await send('Build 412 is green, notes are in the wiki.');
  await shot('1-stacked-tabs');
  await page.locator('.channel .name', { hasText: 'Gaming' }).click();
  await page.locator('aside.panel h2', { hasText: 'Gaming' }).waitFor();
  await shot('2-voice-click-info');
  await page.locator('.channel .name', { hasText: 'Gaming' }).click({ button: 'right' });
  await page.getByRole('menu').waitFor();
  await shot('3-menu');
  await page.keyboard.press('Escape');
  await page.locator('.chat-tab [role=tab]', { hasText: 'dev-notes' }).click();
  admin.setUserState([...admin.users.values()].find(u => u.name === 'n3on')!.session, { channel_id: byName(admin, 'Music').id });
  await wait(1500);
  await shot('4-moved-stays');
  await page.setViewportSize({ width: 390, height: 800 });
  await shot('5-phone');
  console.log('shots done');
} catch (e) {
  console.log('FAILED', e);
} finally {
  for (const c of clients) try { c.disconnect(); } catch {}
  process.exit(0);
}
