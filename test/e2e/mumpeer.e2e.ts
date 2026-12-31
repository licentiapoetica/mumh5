// Drive two built Electron apps against stock Mumble, mumbot peer and mumpeer.
import './english.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type Page } from 'playwright-core';
import electronPath from 'electron';
import { openTls } from '../../electron/tls-transport.ts';
import { generateIdentity } from '../../electron/identity.ts';
import { sameRelayHost } from '../../src/core/mumpeer-signal.ts';
import { MumbleClient } from '../../src/core/client.ts';
import { createCodec } from '../../src/core/proto.ts';
import type { Transport } from '../../src/core/transport.ts';
import { attach } from './attach.ts';

const target = process.env.MUMBLE_TEST_HOST;
const password = process.env.MUMBLE_SUPERUSER_PASSWORD;
const api = process.env.MUMPEER_TEST_API;
const secret = process.env.MUMPEER_API_SECRET;
if (!target || !password || !api || !secret) {
  console.log('Set MUMBLE_TEST_HOST, MUMBLE_SUPERUSER_PASSWORD, MUMPEER_TEST_API and MUMPEER_API_SECRET to run the mumpeer E2E test.');
  process.exit(0);
}
const { hostname: host, port } = new URL(`mumble://${target}`);
const root = path.resolve(import.meta.dirname, '../..');
const { ELECTRON_RUN_AS_NODE, WAYLAND_DISPLAY, ...env } = process.env;
// The relay's TLS port, which the desktop app has to be told unless it is 443
const relayPort = process.env.MUMPEER_TLS_PORT ?? '7443';
const tag = Date.now() % 10000000;

async function waitFor(fn: () => unknown | Promise<unknown>, label: string, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await delay(100);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

async function relayInfo(): Promise<{ host: string; sessions: number }> {
  const response = await fetch(new URL('/v1/status', api), {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(2000)
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function sessionCount(): Promise<number> { return (await relayInfo()).sessions; }

async function adminClient() {
  const identity = generateIdentity('SuperUser');
  const client = new MumbleClient(createCodec());
  const transport: Transport = { onData: null, onClose: null, send: bytes => conn.send(bytes), close: () => conn.close() };
  const conn = openTls(host, Number(port) || 64738, identity.certPem, identity.keyPem, {
    onSecure: () => {}, onData: bytes => transport.onData?.(bytes), onClose: reason => transport.onClose?.(reason)
  });
  client.connect(transport, { username: 'SuperUser', password, os: 'test' });
  try {
    await waitFor(() => client.synced, 'SuperUser login');
    return client;
  } catch (error) {
    client.disconnect();
    throw error;
  }
}

const profiles: string[] = [];
const apps: Awaited<ReturnType<typeof electron.launch>>[] = [];
async function launch(name: string, admin: MumbleClient, address = host): Promise<Page> {
  const profile = mkdtempSync(path.join(tmpdir(), 'mumh5-mumpeer-e2e-'));
  profiles.push(profile);
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [root, `--user-data-dir=${profile}`, '--ozone-platform=x11', '--disable-audio-output'],
    env: { ...env, XDG_SESSION_TYPE: 'x11' } as Record<string, string>
  });
  apps.push(app);
  const page = await app.firstWindow();
  await page.route('https://api.github.com/**', route => route.abort());
  page.on('pageerror', error => console.error('Renderer:', error.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  // Settings in the main window, where the steps look for it
  await page.evaluate(() => localStorage.setItem('mumh5.settingsInline', '1'));
  await page.evaluate(() => {
    // Synthetic video exercises the normal capture dialog without sharing the test machine's display.
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const context = canvas.getContext('2d')!;
      let frame = 0;
      const draw = () => {
        context.fillStyle = frame++ % 2 ? 'blue' : 'red';
        context.fillRect(0, 0, canvas.width, canvas.height);
      };
      draw();
      setInterval(draw, 100);
      return canvas.captureStream(10);
    };
    const pcs: RTCPeerConnection[] = [];
    Object.assign(window, { testPeerConnections: pcs });
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args) {
        const config = args[0] as RTCConfiguration;
        if (localStorage.getItem('mumh5.testFailRelay') && config?.iceTransportPolicy === 'relay') {
          localStorage.removeItem('mumh5.testFailRelay');
          throw new Error('Test failed to establish the relay route');
        }
        const pc = new target(config);
        pcs.push(pc);
        return pc;
      }
    });
  });
  await page.getByRole('dialog', { name: 'Set up your identity' }).waitFor();
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Show servers' }).click();
  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Screen sharing' }).click();
  await page.getByLabel('More ports for mumpeer relays').fill(relayPort);
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: 'Modern' }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByTitle('Add a server').click();
  await page.getByLabel('Address').fill(address);
  await page.getByLabel('Port').fill(port || '64738');
  await page.locator('.modal footer').getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText(/Connected/).first().waitFor();
  const find = () => [...admin.users.values()].find(u => u.name === name);
  await waitFor(() => find()?.hash, name + ' on the Mumble server');
  admin.register(find()!.session);
  await waitFor(() => find()?.userId != null, name + ' registered');
  return page;
}

async function route(page: Page, mode: string, debug?: string) {
  await page.evaluate(debug => {
    if (debug) localStorage.setItem('mumh5.iceDebug', debug);
    else localStorage.removeItem('mumh5.iceDebug');
  }, debug);
  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Screen sharing' }).click();
  await page.getByLabel('Screen sharing connection').selectOption(mode);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
}

async function checkRelayStatus(page: Page, text: string | RegExp, checkTrust = false) {
  await page.getByRole('button', { name: 'Server information', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Server information' });
  await dialog.getByText(text).waitFor({ timeout: 12000 });
  if (checkTrust) {
    await dialog.getByRole('button', { name: 'Forget relay' }).click();
    await dialog.getByText('Relay trust required').waitFor();
    await dialog.getByRole('button', { name: 'Trust relay' }).click();
    await dialog.getByText(/Available ·/).waitFor();
  }
  // What the relay allows, as the bot announces it (a fresh test relay allows everything)
  if (typeof text !== 'string' && text.source.startsWith('Available')) await dialog.getByText('images, files, screen sharing').waitFor();
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
}

const available = (page: Page, checkTrust = false) => checkRelayStatus(page, /Available ·/, checkTrust);

async function startShare(page: Page) {
  await page.getByRole('button', { name: 'Share your screen or camera', exact: true }).click();
  const consent = page.getByRole('button', { name: 'Continue', exact: true });
  if (await consent.isVisible()) await consent.click();
  const dialog = page.getByRole('dialog', { name: 'Share your screen' });
  await dialog.getByLabel('Quality').selectOption('low');
  // Listing is slow on the bare test display and can come back empty (as in share.e2e.ts)
  const sources = dialog.locator('.sources button');
  for (let i = 0; i < 6 && !(await sources.count()); i++) {
    await Promise.race([sources.first().waitFor({ timeout: 20000 }), dialog.getByText('Nothing found').waitFor({ timeout: 20000 })]).catch(() => {});
    if (await dialog.getByText('Nothing found').count()) await dialog.getByRole('button', { name: 'Refresh' }).click();
  }
  await sources.first().click({ timeout: 20000 });
  await dialog.getByRole('button', { name: 'Start sharing', exact: true }).click();
}

async function watch(page: Page, name: string) {
  await page.locator('.sidebar').getByRole('button', { name: `Watch the screen of ${name}`, exact: true }).click();
  const consent = page.getByRole('button', { name: 'Continue', exact: true });
  if (await consent.isVisible()) await consent.click();
}

async function checkPicture(page: Page, route: 'relay-only' | 'fallback' | 'direct') {
  await waitFor(() => page.evaluate(async (route) => {
    const pcs = (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!;
    for (const pc of pcs.filter(pc => pc.connectionState === 'connected')) {
      const stats = await pc.getStats();
      const reports = [...stats.values()];
      const hasVideo = reports.some(stat => stat.type === 'inbound-rtp' && stat.framesDecoded > 1);
      const transport = reports.find(stat => stat.type === 'transport' && stat.selectedCandidatePairId);
      const pair = transport && stats.get(transport.selectedCandidatePairId);
      const local = pair && stats.get(pair.localCandidateId);
      const remote = pair && stats.get(pair.remoteCandidateId);
      if (!hasVideo || !local || !remote) continue;
      if (route === 'direct') return local.candidateType !== 'relay' && remote.candidateType !== 'relay';
      if (local.candidateType !== 'relay' || remote.candidateType !== 'relay') continue;
      if (!['192.0.2.1', '192.0.2.2'].includes(local.address) || !['192.0.2.1', '192.0.2.2'].includes(remote.address)) continue;
      if (route === 'relay-only' && pcs.some(pc => pc.getConfiguration().iceTransportPolicy !== 'relay'
        || pc.localDescription?.sdp.split('\r\n').some(line => line.startsWith('a=candidate:') && !/ typ relay raddr 0\.0\.0\.0 rport 0(?: |$)/.test(line)))) return false;
      return true;
    }
    return false;
  }, route), `decoded video on the ${route} route`, 48000);
}

const admin = await adminClient();
try {
  const relay = await relayInfo();
  assert.equal(relay.sessions, 0, 'run against an idle test relay');
  assert.ok(sameRelayHost(host, relay.host), 'use the relay’s public_host as the host in MUMBLE_TEST_HOST');
  const aliceName = `mumpeer-a-${tag}`, bobName = `mumpeer-b-${tag}`;
  const alice = await launch(aliceName, admin);
  const bob = await launch(bobName, admin);
  await Promise.all([available(alice), available(bob)]);
  await startShare(alice);
  await watch(bob, aliceName);
  await checkPicture(bob, 'relay-only');
  assert.equal(await sessionCount(), 1, 'a fresh profile automatically chose the same-host relay');
  await alice.getByRole('button', { name: 'Stop sharing your screen', exact: true }).click();
  await waitFor(async () => await sessionCount() === 0, 'the automatic pair to close');
  await bob.locator('.sidebar').getByRole('button', { name: `Watch the screen of ${aliceName}`, exact: true }).waitFor({ state: 'detached' });
  console.log('ok: automatic discovery used the same-host relay before ordinary ICE');

  await bob.evaluate(() => localStorage.setItem('mumh5.testFailRelay', '1'));
  await startShare(alice);
  await watch(bob, aliceName);
  await checkPicture(bob, 'direct');
  assert.equal(await bob.evaluate(() => localStorage.getItem('mumh5.testFailRelay')), null, 'the relay was attempted first');
  await waitFor(async () => await sessionCount() === 0, 'the failed automatic pair to close');
  console.log('ok: automatic discovery retried over regular ICE when the relay route failed');

  // Murmur's default plugin-data bucket refills 15 messages in just under four seconds.
  await delay(4000);
  await route(alice, 'relay-only');
  await route(bob, 'relay-only');
  for (const page of [alice, bob]) {
    await page.evaluate(() => { (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!.length = 0; });
  }
  await Promise.all([available(alice, true), available(bob)]);
  await Promise.all([startShare(alice), startShare(bob)]);
  await Promise.all([watch(alice, bobName), watch(bob, aliceName)]);
  await Promise.all([checkPicture(alice, 'relay-only'), checkPicture(bob, 'relay-only')]);
  assert.equal(await sessionCount(), 1, 'reciprocal shares reused one certificate pair');
  console.log('ok: relay-only screen sharing in both directions, via one mumpeer session');
  await alice.getByRole('button', { name: 'Stop sharing your screen', exact: true }).click();
  await bob.locator('.sidebar').getByRole('button', { name: `Watch the screen of ${aliceName}`, exact: true }).waitFor({ state: 'detached' });
  await checkPicture(alice, 'relay-only');
  assert.equal(await sessionCount(), 1, 'ending one share kept the other direction alive');

  await route(alice, 'fallback', 'relay');
  await route(bob, 'fallback', 'relay');
  await waitFor(async () => await sessionCount() === 0, 'the previous pair to close');
  await startShare(alice);
  await watch(bob, aliceName);
  try { await checkPicture(bob, 'fallback'); } catch (error) {
    for (const page of [alice, bob]) {
      const state = await page.evaluate(() => ({
        connections: (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!.map(pc => ({
          connection: pc.connectionState, ice: pc.iceConnectionState, gathering: pc.iceGatheringState,
          signaling: pc.signalingState, iceServers: pc.getConfiguration().iceServers?.length,
          local: pc.localDescription?.type, remote: pc.remoteDescription?.type
        })),
        stage: document.querySelector('.stage')?.textContent?.trim()
      }));
      console.error('Fallback diagnostics:', JSON.stringify(state));
    }
    throw error;
  }
  assert.equal(await sessionCount(), 1, 'fallback was carried by mumpeer');
  console.log('ok: ordinary ICE failed and mumpeer carried the fallback');

  await route(bob, 'standard');
  await waitFor(async () => await sessionCount() === 0, 'the fallback pair to close');
  await route(alice, 'relay-only');
  const connections = () => alice.evaluate(() => (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!.length);
  const before = await connections();
  await startShare(alice);
  await watch(bob, aliceName);
  await bob.getByText('Both users need to allow the same mumpeer relay.', { exact: true }).first().waitFor();
  assert.equal(await sessionCount(), 0, 'a client with mumpeer off cannot trigger a pair');
  assert.equal(await connections(), before, 'relay-only never created a direct peer connection');
  console.log('ok: relay-only fails closed with a client that has mumpeer off');

  await route(alice, 'fallback');
  await route(bob, 'fallback');
  await Promise.all([available(alice), available(bob)]);
  await startShare(alice);
  await watch(bob, aliceName);
  await checkPicture(bob, 'direct');
  assert.equal(await sessionCount(), 0, 'automatic mode kept a working direct route');
  await route(bob, 'off');
  assert.equal(await bob.getByRole('button', { name: 'Share your screen or camera', exact: true }).isDisabled(), true);
  console.log('ok: discovery can be re-enabled, working direct ICE avoids the relay, and sharing can be turned off');

  // Files through the relay: one side asking for it is enough, and only the relay lane is used
  await alice.getByRole('button', { name: 'Stop sharing your screen', exact: true }).click();
  await waitFor(async () => await sessionCount() === 0, 'no pair before the file');
  const fileLink = async (page: Page, mode: string) => {
    await page.getByTitle('Settings').click();
    await page.getByRole('tab', { name: 'Chat and files' }).click();
    await page.getByLabel('Files directly between mumh5 users').selectOption(mode);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
  };
  await fileLink(alice, 'relay');
  await fileLink(bob, 'direct');
  const pcCount = (page: Page) => page.evaluate(() => (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!.length);
  const [aliceBefore, bobBefore] = [await pcCount(alice), await pcCount(bob)];
  await bob.evaluate(() => {
    const seen = (window as any).__fileRoutes = [] as string[];
    new MutationObserver(() => document.querySelectorAll('.media-card .detail').forEach(e => {
      const m = e.textContent?.match(/, (direct|through the relay|through mumpeer)$/);
      if (m && !seen.includes(m[1])) seen.push(m[1]);
    })).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const fileData = Buffer.alloc(3 * 1024 * 1024);
  for (let i = 0; i < fileData.length; i += 65536) crypto.getRandomValues(fileData.subarray(i, i + 65536));
  const fileName = `mumpeer-${tag}.bin`;
  const filePath = path.join(mkdtempSync(path.join(tmpdir(), 'mumh5-mumpeer-file-')), fileName);
  profiles.push(path.dirname(filePath));
  writeFileSync(filePath, fileData);
  await attach(alice.locator('.chat .composer input[type=file]').first(), filePath);
  await bob.locator('.chat .msg .file', { hasText: fileName }).locator(`a[download="${fileName}"]`).waitFor({ timeout: 60000 });
  assert.deepEqual(await bob.evaluate(() => (window as any).__fileRoutes), ['through mumpeer']);
  for (const [page, before] of [[alice, aliceBefore], [bob, bobBefore]] as const) {
    const policies = await page.evaluate(n => (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!
      .slice(n).map(pc => pc.getConfiguration().iceTransportPolicy), before);
    assert.ok(policies.length && policies.every(p => p === 'relay'), `only the relay lane: ${policies}`);
  }
  // The details on both sides name the mumpeer link
  const fileDetails = (page: Page) => page.locator('.chat .msg .file', { hasText: fileName }).getByRole('region', { name: 'Transfer details' });
  await bob.getByRole('button', { name: `Transfer details of ${fileName}` }).click();
  await fileDetails(bob).locator('li', { hasText: aliceName }).getByText('Mumpeer link used').waitFor();
  await fileDetails(bob).locator('li', { hasText: aliceName }).getByText('mumpeer, done').waitFor();
  await alice.getByRole('button', { name: `Transfer details of ${fileName}` }).click();
  await fileDetails(alice).locator('li', { hasText: bobName }).getByText('Mumpeer link used').waitFor();
  if (process.env.SHOTS_DIR) {
    await bob.locator('.chat .msg .file', { hasText: fileName }).screenshot({ path: path.join(process.env.SHOTS_DIR, 'file-mumpeer-receiver.png') });
    await alice.locator('.chat .msg .file', { hasText: fileName }).screenshot({ path: path.join(process.env.SHOTS_DIR, 'file-mumpeer-sender.png') });
  }
  console.log('ok: a file through mumpeer when one side asks for it, with no direct route');

  // Both allow direct, the receiver declines it: the relay carries the file instead
  await fileLink(alice, 'direct');
  const [aliceBefore2, bobBefore2] = [await pcCount(alice), await pcCount(bob)];
  const declinedName = `declined-${tag}.bin`;
  const declinedPath = path.join(path.dirname(filePath), declinedName);
  writeFileSync(declinedPath, fileData.subarray(0, 1024 * 1024));
  await attach(alice.locator('.chat .composer input[type=file]').first(), declinedPath);
  const declinedCard = bob.locator('.chat .msg .file', { hasText: declinedName });
  await declinedCard.getByRole('button', { name: 'Decline', exact: true }).click({ timeout: 15000 });
  await declinedCard.locator(`a[download="${declinedName}"]`).waitFor({ timeout: 60000 });
  await bob.getByRole('button', { name: `Transfer details of ${declinedName}` }).click();
  const declinedDetails = declinedCard.getByRole('region', { name: 'Transfer details' }).locator('li', { hasText: aliceName });
  await declinedDetails.getByText('Mumpeer link used').waitFor();
  for (const [page, before] of [[alice, aliceBefore2], [bob, bobBefore2]] as const) {
    const policies = await page.evaluate(n => (window as Window & { testPeerConnections?: RTCPeerConnection[] }).testPeerConnections!
      .slice(n).map(pc => pc.getConfiguration().iceTransportPolicy), before);
    assert.ok(policies.length && policies.every(p => p === 'relay'), `declined direct, only the relay lane: ${policies}`);
  }
  console.log('ok: a declined direct connection falls back to mumpeer');
  await fileLink(alice, 'off');
  await fileLink(bob, 'off');

  if (host === '127.0.0.1') {
    const otherHost = await launch(`mumpeer-alias-${tag}`, admin, 'localhost');
    await checkRelayStatus(otherHost, 'Relay announced on a different host');
    await route(alice, 'automatic');
    await startShare(alice);
    await watch(otherHost, aliceName);
    await checkPicture(otherHost, 'direct');
    assert.equal(await sessionCount(), 0, 'automatic mode skipped a relay advertised on a different host');
    console.log('ok: an announcement for a different host kept the regular route');
  }
} finally {
  admin.disconnect();
  await Promise.allSettled(apps.map(app => app.close()));
  for (const profile of profiles) rmSync(profile, { recursive: true, force: true });
}
