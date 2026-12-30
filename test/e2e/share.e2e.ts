// Screen sharing between two instances of the built app on a real Mumble server.
//   npm run build && MUMBLE_TEST_HOST=localhost:64739 npm run test:e2e:share
import './english.ts';
import { _electron as electron, type Page } from 'playwright-core';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startGateway } from './gateway.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { attach } from './attach.ts';

const target = process.env.MUMBLE_TEST_HOST;
if (!target) {
  console.log('MUMBLE_TEST_HOST not set, skipping');
  process.exit(0);
}
const [host, port] = target.split(':');
const root = path.resolve(import.meta.dirname, '../..');
const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
const tag = Date.now() % 100000;

async function launch() {
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [root, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-'))}`, '--ozone-platform=x11',
      '--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream', '--disable-audio-output'],
    env: env as Record<string, string>
  });
  const page = await app.firstWindow();
  page.on('console', m => { if (m.type() === 'error') console.log('[renderer]', m.text()); });
  await page.setViewportSize({ width: 1280, height: 800 });
  // Settings in the main window, where the steps look for it
  await page.evaluate(() => localStorage.setItem('mumh5.settingsInline', '1'));
  return { app, page };
}

// Identity wizard, then connect; the username comes from the identity
async function join(page: Page, name: string) {
  await page.getByRole('dialog', { name: 'Set up your identity' }).waitFor();
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  // The steps below use the server list directly
  await page.getByRole('button', { name: 'Show servers' }).click();
  // Written for the Modern layout; Stacked is the default
  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: 'Modern' }).click();
  await page.getByRole('tab', { name: 'Sounds' }).click();
  for (const name of ['A screen share started (yours or in your channel)', 'A screen share stopped', 'Someone started watching your screen', 'Someone stopped watching your screen']) {
    await page.getByRole('checkbox', { name, exact: true }).check();
  }
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByTitle('Add a server').click();
  await page.getByLabel('Address').fill(host);
  await page.getByLabel('Port').fill(port);
  await page.locator('.modal footer').getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText(/Connected/).first().waitFor();
}

const cleanup: (() => void)[] = [];
const alice = await launch();
const bob = await launch();
const aliceName = `share-a-${tag}`, bobName = `share-b-${tag}`;
try {
  await join(alice.page, aliceName);

  // Alice starts sharing: a note about IP addresses once, then the source picker
  const shareBtn = alice.page.locator('.me').getByRole('button', { name: 'Share your screen' });
  await shareBtn.click();
  await alice.page.getByText(/You see each other's IP address/).waitFor();
  await alice.page.getByRole('button', { name: 'Continue' }).click();
  // The dialog: pick a source, see the preview, then start
  const picker = alice.page.getByRole('dialog', { name: 'Share your screen' });
  const startBtn = picker.getByRole('button', { name: 'Start sharing' });
  const pickAndStart = async (choose?: () => Promise<unknown>) => {
    assert.ok(await startBtn.isDisabled(), 'nothing can start before a source is chosen');
    // Listing is slow on the bare test display and can come back empty the first time
    for (let i = 0; i < 6 && !(await picker.locator('.sources button').count()); i++) {
      await Promise.race([picker.locator('.sources button').first().waitFor({ timeout: 40000 }), picker.getByText('Nothing found').waitFor({ timeout: 40000 })]).catch(() => {});
      if (await picker.getByText('Nothing found').count()) await picker.getByRole('button', { name: 'Refresh' }).click();
    }
    await picker.locator('.sources button').first().click();
    await alice.page.waitForFunction(() => (document.querySelector('.preview video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 15000 });
    await choose?.();
    await startBtn.click();
  };
  await picker.getByLabel('Quality').selectOption('low');
  await pickAndStart();
  await alice.page.locator('.stage .status', { hasText: '0 watching' }).waitFor();
  await alice.page.locator('.sidebar .row.user.self').getByTitle('You are sharing your screen').waitFor();
  // The sharer sees what is being sent, large by default; the tiles themselves never carry the picture
  const ownView = alice.page.getByRole('region', { name: 'Screen share' });
  await ownView.getByText('Your screen').waitFor();
  await alice.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 15000 });
  assert.equal(await alice.page.locator('.stage .tile video').count(), 0);
  await ownView.getByRole('button', { name: 'Back to tiles' }).click();
  await ownView.waitFor({ state: 'detached' });
  await alice.page.locator('.stage .tile.self').click();
  await ownView.waitFor();
  const lowFps = await alice.page.evaluate(() => ((document.querySelector('.spot .pic > video') as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].getSettings().frameRate!);
  assert.ok(lowFps <= 30, `capture slowed to the quality's frame rate: ${lowFps}`);
  console.log('ok: sharing started from the dialog, own stream shown large');

  // Stacked layout: only the picture, as wide as the chat, and the layout stays stacked on narrow windows
  const setLayout = async (name: string) => {
    await alice.page.getByTitle('Settings').click();
    await alice.page.getByRole('tab', { name: 'Appearance' }).click();
    await alice.page.getByRole('radio', { name }).click();
    await alice.page.getByRole('button', { name: 'Done', exact: true }).click();
  };
  await setLayout('Stacked');
  await alice.page.locator('.app.stacked .stage.solo').waitFor();
  assert.equal(await alice.page.locator('.stage .tiles').count(), 0, 'no participant tiles in the stacked layout');
  const fits = () => alice.page.evaluate(() => {
    const v = document.querySelector('.stage.solo .pic > video') as HTMLVideoElement, c = document.querySelector('.chat')!;
    return v.videoWidth > 0 && Math.abs(v.getBoundingClientRect().width - c.getBoundingClientRect().width) < 2;
  });
  await alice.page.waitForFunction(() => (document.querySelector('.stage.solo .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0);
  assert.ok(await fits(), 'picture as wide as the chat');
  await alice.page.setViewportSize({ width: 600, height: 800 });
  await alice.page.locator('.app.stacked .stage.solo .pic > video').waitFor();
  assert.ok(await fits(), 'still as wide as the chat on a narrow window');
  // On a short window the picture gives way and the chat keeps about five lines
  await alice.page.setViewportSize({ width: 600, height: 700 });
  const heights = () => alice.page.evaluate(() => [document.querySelector('.chat [role=log]')!.getBoundingClientRect().height, document.querySelector('.stage.solo .pic > video')!.getBoundingClientRect().height]);
  await alice.page.waitForFunction(() => document.querySelector('.stage.solo .pic > video')!.getBoundingClientRect().height < 250);
  const [logH, videoH] = await heights();
  assert.ok(logH >= 120, `chat keeps its lines: ${logH}`);
  assert.ok(videoH > 40, `the picture is still shown: ${videoH}`);
  await alice.page.setViewportSize({ width: 600, height: 800 });
  // The handle at the chat sizes the picture: smaller gives the chat room, larger stops at the chat's minimum
  const chatHandle = alice.page.getByRole('separator', { name: 'Height of the stream' });
  await chatHandle.focus();
  for (let i = 0; i < 12; i++) await alice.page.keyboard.press('ArrowUp');
  await alice.page.waitForFunction(() => document.querySelector('.stage.solo .pic > video')!.getBoundingClientRect().height < 125);
  const grown = (await heights())[0];
  for (let i = 0; i < 40; i++) await alice.page.keyboard.press('ArrowDown');
  await alice.page.waitForFunction(() => document.querySelector('.chat [role=log]')!.getBoundingClientRect().height < 130);
  const [smallest, videoNow] = await heights();
  assert.ok(grown > smallest, `a smaller picture leaves the chat more: ${grown}, ${smallest}`);
  assert.ok(smallest >= 124, `not below the minimum: ${smallest}`);
  assert.ok(videoNow > 125, `the picture grew: ${videoNow}`);
  console.log(`ok: stacked chat resizable (${Math.round(grown)} px down to ${Math.round(smallest)} px)`);
  if (process.env.SHOTS_DIR) await alice.page.screenshot({ path: `${process.env.SHOTS_DIR}/stacked.png` });
  await alice.page.getByText('0 watching').waitFor();
  await alice.page.setViewportSize({ width: 1280, height: 800 });
  await setLayout('Modern');
  await alice.page.locator('.stage .tiles').waitFor();
  console.log('ok: stacked layout shows only the picture and stays stacked when narrow');

  // Bob connects afterwards and still learns about the stream
  await join(bob.page, bobName);
  // Next to the name in the channel list, and on the tile above the chat
  const watch = bob.page.locator('.sidebar').getByRole('button', { name: `Watch the screen of ${aliceName}`, exact: true });
  await watch.waitFor();
  const tile = bob.page.locator('.stage .tile', { hasText: aliceName });
  await tile.waitFor();
  console.log('ok: a late joiner sees who is sharing');

  // The tiles fill the stage exactly, whatever its size
  const fills = () => bob.page.evaluate(() => {
    const grid = document.querySelector('.stage .tiles')!.getBoundingClientRect();
    const tiles = [...document.querySelectorAll('.stage .tile')].map(e => e.getBoundingClientRect());
    const left = Math.min(...tiles.map(r => r.left)), right = Math.max(...tiles.map(r => r.right));
    const top = Math.min(...tiles.map(r => r.top)), bottom = Math.max(...tiles.map(r => r.bottom));
    return { ok: left - grid.left < 10 && grid.right - right < 10 && top - grid.top < 10 && grid.bottom - bottom < 10, height: Math.round(tiles[0].height), count: tiles.length };
  });
  const first = await fills();
  assert.ok(first.ok && first.count === 2, `tiles fill the stage: ${JSON.stringify(first)}`);
  const handle = bob.page.getByRole('separator', { name: 'Resize the tiles' });
  await handle.focus();
  for (let i = 0; i < 8; i++) await bob.page.keyboard.press('ArrowDown');
  await bob.page.waitForFunction(h => Math.round(document.querySelector('.stage .tile')!.getBoundingClientRect().height) > h, first.height);
  const taller = await fills();
  assert.ok(taller.ok, 'still filled after making the stage taller');
  await bob.page.setViewportSize({ width: 820, height: 700 });
  await bob.page.waitForFunction(() => document.querySelector('.stage .tiles')!.getBoundingClientRect().width < 700);
  assert.ok((await fills()).ok, 'still filled after making the window narrower');
  await bob.page.setViewportSize({ width: 1280, height: 800 });
  for (let i = 0; i < 8; i++) await bob.page.keyboard.press('ArrowUp');
  if (process.env.SHOTS_DIR) await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/tiles.png` });
  console.log(`ok: tiles fill the stage at every size (${first.height} to ${taller.height} px tall)`);

  await tile.click();
  await bob.page.getByRole('button', { name: 'Continue' }).click();
  const view = bob.page.getByRole('region', { name: 'Screen share' });
  await view.getByText(aliceName).waitFor();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 20000 });
  const size = await bob.page.evaluate(() => { const v = document.querySelector('.spot .pic > video') as HTMLVideoElement; return [v.videoWidth, v.videoHeight]; });
  await alice.page.locator('.stage .status', { hasText: '1 watching' }).waitFor();
  console.log(`ok: bob receives the picture (${size[0]}x${size[1]}), alice sees one viewer`);

  if (process.env.SHOTS_DIR) { await bob.page.waitForTimeout(500); await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/meeting.png` }); }
  // Right-click on the picture: statistics for both sides
  const nerd = async (page: Page, expect: RegExp[]) => {
    await page.locator('.spot .pic > video').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Stats for nerds' }).click();
    const box = page.getByRole('status', { name: 'Stream statistics' });
    for (const e of expect) await box.getByText(e).first().waitFor({ timeout: 8000 });
    const text = (await box.innerText()).replace(/\n+/g, ' | ');
    // Recorded since the connection began, not only while this is open
    await box.getByRole('button', { name: 'Show history' }).click();
    await box.getByRole('table', { name: 'Statistics history' }).locator('tbody tr').nth(1).waitFor({ timeout: 8000 });
    await box.getByRole('button', { name: 'Copy history' }).click();
    await box.getByText('Copied', { exact: true }).waitFor();
    await box.getByRole('button', { name: 'Close statistics' }).click();
    await box.waitFor({ state: 'detached' });
    return text;
  };
  const viewerStats = await nerd(bob.page, [/^(VP8|VP9|H264|AV1)/, /^\d+x\d+/, /^\d+ kbit\/s$/, /^direct/]);
  const sharerStats = await nerd(alice.page, [new RegExp(`To ${bobName}`), /^(VP8|VP9|H264|AV1)/, /^\d+ kbit\/s$/]);
  console.log(`ok: stats for nerds (viewer: ${viewerStats.slice(0, 200)}...)`);
  assert.ok(sharerStats.includes('Round trip'));

  // Touch screens: holding a finger on the picture opens the same menu
  await bob.page.evaluate(() => {
    const el = document.querySelector('.spot .pic')!;
    const r = el.getBoundingClientRect();
    const touch = new Touch({ identifier: 1, target: el, clientX: r.left + 40, clientY: r.top + 40 });
    el.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], bubbles: true }));
  });
  await bob.page.getByRole('menuitem', { name: 'Stats for nerds' }).waitFor({ timeout: 3000 });
  await bob.page.keyboard.press('Escape');
  console.log('ok: long press on the picture opens the menu');

  // The wheel zooms toward the pointer, dragging pans; the panel in the corner shows the whole
  // picture with the part in view framed, and has a slider and buttons
  const spotBox = (await bob.page.locator('.spot .pic > video').boundingBox())!;
  const transform = () => bob.page.evaluate(() => getComputedStyle(document.querySelector('.spot .pic > video')!).transform);
  // The picture point under the pointer, in stream pixels, from the video's on-screen box
  const under = (x: number, y: number) => bob.page.evaluate(([x, y]) => {
    const v = document.querySelector('.spot .pic > video') as HTMLVideoElement;
    const r = v.getBoundingClientRect();
    const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    return [(x - r.left - (r.width - v.videoWidth * s) / 2) / s, (y - r.top - (r.height - v.videoHeight * s) / 2) / s];
  }, [x, y]);
  const slider = view.getByRole('slider', { name: 'Zoom' });
  const frameShare = () => bob.page.evaluate(() => {
    const map = document.querySelector('.spot .map')!.getBoundingClientRect(), seen = document.querySelector('.spot .seen')!.getBoundingClientRect();
    return { w: seen.width / map.width, h: seen.height / map.height, x: (seen.left - map.left) / map.width };
  });
  // The view is wider than the picture: near enough to its middle, and zoomed until it fills the width
  const at = { x: spotBox.x + spotBox.width * 0.4, y: spotBox.y + spotBox.height * 0.4 };
  const before = await under(at.x, at.y);
  await bob.page.mouse.move(at.x, at.y);
  // The panel only appears once zoomed, not on hover
  await bob.page.waitForTimeout(300);
  assert.equal(await view.getByRole('group', { name: 'Zoom' }).count(), 0, 'no zoom panel before zooming');
  // Only a magnifier button, shown on hover
  const zoomButton = view.locator('.pic .zoom-btn');
  await bob.page.waitForFunction(() => getComputedStyle(document.querySelector('.spot .zoom-btn')!).visibility === 'visible');
  if (process.env.SHOTS_DIR) { await bob.page.waitForTimeout(200); await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/zoom-button.png` }); }
  await bob.page.mouse.move(spotBox.x + spotBox.width / 2, spotBox.y - 60);
  await bob.page.waitForFunction(() => getComputedStyle(document.querySelector('.spot .zoom-btn')!).visibility === 'hidden');
  await bob.page.mouse.move(at.x, at.y);
  await bob.page.mouse.wheel(0, -800);
  await bob.page.waitForFunction(() => Number((document.querySelector('.spot .zoom input') as HTMLInputElement).value) > 1, null, { timeout: 3000 });
  const level = Math.round(Number(await slider.inputValue()) * 100);
  const after = await under(at.x, at.y);
  assert.ok(Math.abs(after[0] - before[0]) < 4 && Math.abs(after[1] - before[1]) < 4, `the point under the pointer stays (${before} -> ${after})`);
  const framed = await frameShare();
  assert.ok(Math.abs(Math.min(framed.w, framed.h) - 100 / level) < 0.05, `the frame shows the part in view (${JSON.stringify(framed)} at ${level}%)`);
  const zoomed = await transform();
  await bob.page.mouse.down();
  await bob.page.mouse.move(at.x + 60, at.y + 40, { steps: 4 });
  await bob.page.mouse.up();
  assert.notEqual(await transform(), zoomed, 'dragging pans the picture');
  // A click on the right edge of the map moves the view there
  const map = (await view.locator('.map').boundingBox())!;
  await bob.page.mouse.click(map.x + map.width - 2, map.y + map.height / 2);
  const moved = await frameShare();
  assert.ok(moved.x + moved.w > 0.98, `the map moves the view (${JSON.stringify(moved)})`);
  if (process.env.SHOTS_DIR) await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/zoom.png` });
  await view.getByRole('button', { name: 'Zoom in' }).click();
  assert.ok(Number(await slider.inputValue()) * 100 > level, 'zoom in button');
  // The panel is there only while the pointer is on the picture, and stays during a drag that leaves it
  const panelOpacity = (o: string) => bob.page.waitForFunction(o => getComputedStyle(document.querySelector('.spot .zoom')!).opacity === o, o, { timeout: 3000 });
  const outside = { x: spotBox.x + spotBox.width / 2, y: spotBox.y - 60 };
  const leave = async () => { await bob.page.mouse.move(outside.x, outside.y); await bob.page.mouse.move(outside.x + 1, outside.y); await panelOpacity('0'); };
  const enter = async () => { await bob.page.mouse.move(at.x, at.y); await panelOpacity('1'); };
  await leave();
  assert.equal(await bob.page.evaluate(() => getComputedStyle(document.querySelector('.spot .zoom')!).pointerEvents), 'none', 'the hidden panel takes no clicks');
  await enter();
  const mapNow = (await view.locator('.map').boundingBox())!;
  for (const from of [at, { x: mapNow.x + mapNow.width / 2, y: mapNow.y + mapNow.height / 2 }]) {
    await bob.page.mouse.move(from.x, from.y);
    await bob.page.mouse.down();
    await bob.page.mouse.move(outside.x, outside.y, { steps: 4 });
    await bob.page.waitForTimeout(250);
    assert.equal(await bob.page.evaluate(() => getComputedStyle(document.querySelector('.spot .zoom')!).opacity), '1', 'the panel stays during a drag');
    await bob.page.mouse.up();
    await leave();
    await enter();
  }
  // Having used the slider does not pin the panel open
  await slider.click();
  await leave();
  await enter();
  console.log('ok: the zoom panel hides when the pointer leaves the picture');
  await bob.page.locator('.spot .pic > video').click({ button: 'right' });
  await bob.page.getByRole('menuitem', { name: 'Reset zoom' }).click();
  await bob.page.waitForFunction(() => getComputedStyle(document.querySelector('.spot .pic > video')!).transform === 'none');
  await view.getByRole('group', { name: 'Zoom' }).waitFor({ state: 'detached' });
  // The magnifier button zooms to 200% around the centre
  await bob.page.mouse.move(at.x, at.y);
  await zoomButton.click();
  await view.getByRole('group', { name: 'Zoom' }).waitFor();
  assert.equal(await slider.inputValue(), '2');
  assert.equal(await zoomButton.count(), 0, 'the button gives way to the panel');
  await bob.page.locator('.spot .pic > video').click({ button: 'right' });
  await bob.page.getByRole('menuitem', { name: 'Reset zoom' }).click();
  await zoomButton.waitFor({ state: 'attached' });
  console.log(`ok: wheel zooms the picture (${level}%), drag and the map pan, buttons and reset`);

  // The large picture can move to a window of its own
  const opened = bob.app.waitForEvent('window');
  // From the right-click menu on the picture
  await bob.page.locator('.spot .pic > video').click({ button: 'right' });
  await bob.page.getByRole('menuitem', { name: 'Open in a separate window' }).click();
  const streamWindow = await opened;
  await streamWindow.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 15000 });
  // Only a bar with the controls stays in the main window
  await view.getByText('In a separate window').waitFor();
  assert.equal(await view.locator('video').count(), 0, 'no picture left in the main window');
  await view.getByRole('button', { name: 'Bring back' }).waitFor();
  // The separate window zooms too, with the same panel in the app's styles
  const popBox = (await streamWindow.locator('video').first().boundingBox())!;
  await streamWindow.mouse.move(popBox.x + popBox.width * 0.4, popBox.y + popBox.height * 0.4);
  assert.equal(await streamWindow.getByRole('group', { name: 'Zoom' }).count(), 0, 'no zoom panel in the window before zooming');
  await streamWindow.waitForFunction(() => getComputedStyle(document.querySelector('.zoom-btn')!).visibility === 'visible', null, { timeout: 3000 });
  await streamWindow.mouse.wheel(0, -400);
  const popPanel = streamWindow.getByRole('group', { name: 'Zoom' });
  await popPanel.waitFor({ timeout: 3000 });
  const popOpacity = (o: string) => streamWindow.waitForFunction(o => getComputedStyle(document.querySelector('.zoom')!).opacity === o, o, { timeout: 3000 });
  await popOpacity('1');
  await streamWindow.mouse.move(-20, -20, { steps: 3 });
  await popOpacity('0');
  await streamWindow.mouse.move(popBox.x + popBox.width * 0.4, popBox.y + popBox.height * 0.4, { steps: 3 });
  await popOpacity('1');
  assert.ok(Number(await popPanel.getByRole('slider', { name: 'Zoom' }).inputValue()) > 1, 'zoomed in the separate window');
  assert.notEqual(await streamWindow.evaluate(() => getComputedStyle(document.querySelector('video')!).transform), 'none');
  const panelBox = (await popPanel.boundingBox())!;
  assert.ok(Math.abs(panelBox.x + panelBox.width + 8 - popBox.width) < 4 && Math.abs(panelBox.y + panelBox.height + 8 - popBox.height) < 4,
    `the panel sits in the bottom right corner of the window (${JSON.stringify(panelBox)} in ${popBox.width}x${popBox.height})`);
  for (let i = 0; i < 6 && await popPanel.count(); i++) await popPanel.getByRole('button', { name: 'Zoom out' }).click();
  await popPanel.waitFor({ state: 'detached' });
  console.log('ok: the separate window zooms with the same panel');
  // F for full screen, where the pointer and the zoom controls go away until something moves
  const popFull = (on: boolean) => streamWindow.waitForFunction(on => !!document.fullscreenElement === on, on, { timeout: 5000 });
  const popIdle = (on: boolean) => streamWindow.waitForFunction(on => {
    const cursor = getComputedStyle(document.querySelector('video')!).cursor, shown = getComputedStyle(document.querySelector('.zoom-btn, .zoom')!).opacity;
    return on ? cursor === 'none' && shown === '0' : cursor !== 'none' && shown === '1';
  }, on, { timeout: 6000 });
  await streamWindow.keyboard.press('f');
  await popFull(true);
  await popIdle(true);
  await streamWindow.mouse.move(300, 200, { steps: 3 });
  await popIdle(false);
  // Zoomed, with the button that was clicked still focused
  await streamWindow.getByRole('button', { name: 'Zoom in' }).click();
  await popPanel.waitFor();
  await popIdle(true);
  await streamWindow.mouse.move(320, 220, { steps: 3 });
  await popIdle(false);
  await streamWindow.keyboard.press('f');
  await popFull(false);
  await streamWindow.waitForTimeout(3000);
  await popIdle(false);
  console.log('ok: F toggles full screen in the separate window, and the controls hide there');
  await streamWindow.close();
  await view.getByRole('button', { name: 'Open in a separate window' }).waitFor();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0);
  console.log('ok: stream in a separate window, back when it is closed');

  // Full screen: the app must grant it, or the button does nothing
  await view.getByRole('button', { name: 'Full screen' }).click();
  await bob.page.waitForFunction(() => document.fullscreenElement?.classList.contains('spot'), null, { timeout: 5000 });
  await bob.page.evaluate(() => document.exitFullscreen());
  await bob.page.waitForFunction(() => !document.fullscreenElement);
  await bob.page.locator('.composer .input[contenteditable="true"]').focus();
  await bob.page.keyboard.press('f');
  assert.equal(await bob.page.evaluate(() => !!document.fullscreenElement), false, 'F types in the message box');
  await bob.page.keyboard.press('Backspace');
  await bob.page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await bob.page.keyboard.press('f');
  await bob.page.waitForFunction(() => document.fullscreenElement?.classList.contains('spot'), null, { timeout: 5000 });
  await bob.page.keyboard.press('f');
  await bob.page.waitForFunction(() => !document.fullscreenElement);
  // A layout without Latin letters
  const cyrillicF = () => bob.page.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '\u0430', code: 'KeyF', bubbles: true, cancelable: true })); });
  await cyrillicF();
  await bob.page.waitForFunction(() => document.fullscreenElement?.classList.contains('spot'), null, { timeout: 5000 });
  await cyrillicF();
  await bob.page.waitForFunction(() => !document.fullscreenElement);
  // Behind the start screen the picture is out of sight, and F leaves it there
  await bob.page.evaluate(() => {
    document.querySelector('.spot')!.parentElement!.inert = true;
    (window as any).asked = 0;
    const real = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (o) { (window as any).asked++; return real.call(this, o); };
  });
  await bob.page.keyboard.press('f');
  assert.equal(await bob.page.evaluate(() => { document.querySelector<HTMLElement>('.spot')!.parentElement!.inert = false; return (window as any).asked; }), 0, 'F ignores a picture that is out of reach');
  console.log('ok: full screen, by button and by F');

  // Back to tiles hides the picture; the sharer's tile brings it back
  await view.getByRole('button', { name: 'Back to tiles' }).click();
  await view.waitFor({ state: 'detached' });
  assert.equal(await bob.page.locator('.stage .tile video').count(), 0);
  await tile.click();
  await view.waitFor();
  console.log('ok: large view hidden and shown again from the tile');

  // Leaving and coming back
  await view.getByRole('button', { name: 'Stop watching' }).click();
  await view.waitFor({ state: 'detached' });
  await alice.page.locator('.stage .status', { hasText: '0 watching' }).waitFor();
  // The sharer's profile says so and offers to watch
  await bob.page.locator('.sidebar .row.user', { hasText: aliceName }).click();
  const profile = bob.page.getByRole('dialog', { name: /^Profile of / });
  await profile.getByText('Sharing their screen').waitFor();
  await profile.getByRole('button', { name: 'Watch' }).click();
  await profile.getByRole('button', { name: 'Stop watching' }).waitFor();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 20000 });
  console.log('ok: stop watching, watch again from the profile');

  // Alice stops: the view and the indicator go away
  await alice.page.locator('.me').getByRole('button', { name: 'Stop sharing your screen' }).click();
  await view.waitFor({ state: 'detached' });
  await watch.waitFor({ state: 'detached' });
  await profile.getByText('Sharing their screen').waitFor({ state: 'detached' });
  await bob.page.keyboard.press('Escape');
  await profile.waitFor({ state: 'detached' });
  assert.equal(await alice.page.locator('.stage .status').count(), 0);
  console.log('ok: stopping ends the stream for viewers');

  // Camera instead of the screen, and a relay for networks without direct connections: both
  // instances point at a mumh5 gateway, and the viewer is limited to the relay over TCP
  const relayStun = 19500 + Math.floor(Math.random() * 500);
  const { process: relay, port: relayPort } = await startGateway({
    ...env, MUMH5_PORT: '0', MUMH5_ALLOW_ANY: '1', MUMH5_ALLOW_PRIVATE: '1', MUMH5_STUN_PORT: String(relayStun), MUMH5_STUN_BIND: '127.0.0.1', MUMH5_TURN_IP: '127.0.0.1'
  });
  cleanup.push(() => relay.kill());
  for (const p of [alice.page, bob.page]) {
    await p.getByTitle('Settings').click();
    await p.getByRole('tab', { name: 'Screen sharing' }).click();
    await p.getByLabel('Relay').fill(`http://127.0.0.1:${relayPort}`);
    await p.getByLabel('Relay').blur();
    await p.getByRole('button', { name: 'Done', exact: true }).click();
  }
  await bob.page.evaluate(() => localStorage.setItem('mumh5.iceDebug', 'relay-tcp'));

  await shareBtn.click();
  await picker.getByRole('tab', { name: 'Camera' }).click();
  await alice.page.waitForFunction(() => (document.querySelector('.preview video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 15000 });
  assert.equal(await picker.getByLabel('Sound').count(), 0, 'no extra sound with a camera');
  await startBtn.click();
  await alice.page.locator('.sidebar .row.user.self').getByTitle('You are sharing your camera').waitFor();
  // Cameras play in the tiles and come on by themselves, like in a video call
  const cam = bob.page.locator('.sidebar').getByRole('button', { name: `Watch the camera of ${aliceName}`, exact: true });
  await cam.waitFor();
  const liveCams = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.stage .tile video')].filter(v => (v as HTMLVideoElement).videoWidth > 0).length);
  const camsShown = (p: Page, n: number) => p.waitForFunction(
    want => [...document.querySelectorAll('.stage .tile video')].filter(v => (v as HTMLVideoElement).videoWidth > 0).length === want, n, { timeout: 30000 });
  await camsShown(bob.page, 1);
  // One person's camera can be hidden, and shown again
  await bob.page.locator('.stage .tile', { hasText: aliceName }).click({ button: 'right' });
  await bob.page.getByRole('menuitem', { name: 'Hide camera' }).click();
  await camsShown(bob.page, 0);
  await alice.page.locator('.stage .status', { hasText: '0 watching' }).waitFor();
  await bob.page.locator('.stage .tile', { hasText: aliceName }).click({ button: 'right' });
  await bob.page.getByRole('menuitem', { name: 'Show camera' }).click();
  await camsShown(bob.page, 1);
  assert.equal(await bob.page.getByRole('region', { name: 'Screen share' }).count(), 0, 'a camera does not take over the stage by itself');

  // Settings, Video: the camera stays off until the preview is asked for, and the choices are used
  const previewHeight = (p: Page, h: number) => p.waitForFunction(
    want => (document.querySelector('video[aria-label="Camera preview"]') as HTMLVideoElement | null)?.videoHeight === want, h, { timeout: 15000 });
  await bob.page.getByTitle('Settings').click();
  await bob.page.getByRole('tab', { name: 'Video' }).click();
  assert.equal(await bob.page.getByLabel('Camera preview').evaluate(v => (v as HTMLVideoElement).srcObject), null, 'no camera before asking');
  await bob.page.getByLabel('Resolution').selectOption('480');
  await bob.page.getByLabel('Frame rate').selectOption('15');
  await bob.page.getByRole('button', { name: 'Preview camera' }).click();
  await previewHeight(bob.page, 480);
  assert.ok(await bob.page.getByLabel('Device').locator('option').count() >= 3, 'default and both fake cameras listed');
  await bob.page.getByLabel('Resolution').selectOption('720');
  await previewHeight(bob.page, 720);
  await bob.page.getByLabel('Resolution').selectOption('480');
  await previewHeight(bob.page, 480);
  await bob.page.getByRole('button', { name: 'Stop preview' }).click();
  assert.equal(await bob.page.getByLabel('Camera preview').evaluate(v => (v as HTMLVideoElement).srcObject), null, 'preview released');
  await bob.page.getByRole('button', { name: 'Done', exact: true }).click();
  console.log('ok: Video settings preview the chosen camera and release it');

  // The camera button turns it on directly: both now see both, each one their own mirrored
  await bob.page.locator('.me').getByRole('button', { name: 'Turn on your camera' }).click();
  await camsShown(bob.page, 2);
  await camsShown(alice.page, 2);
  assert.equal(await bob.page.locator('.me').getByRole('button', { name: 'Share your screen or camera' }).isDisabled(), true, 'one stream at a time');
  assert.equal(await bob.page.locator('.stage .tile.self video.mirror').count(), 1, 'own camera is mirrored');
  const ownHeight = (h: number) => bob.page.waitForFunction(
    want => (document.querySelector('.stage .tile.self video') as HTMLVideoElement | null)?.videoHeight === want, h, { timeout: 15000 });
  await ownHeight(480);
  // Changes reach the running camera without restarting the stream
  await bob.page.getByTitle('Settings').click();
  await bob.page.getByRole('tab', { name: 'Video' }).click();
  await bob.page.getByText('Your channel can see this').waitFor();
  await bob.page.getByLabel('Resolution').selectOption('720');
  await previewHeight(bob.page, 720);
  await bob.page.getByLabel('Mirror my own picture').uncheck();
  assert.equal(await bob.page.locator('.stage .tile.self video.mirror').count(), 0, 'mirror off');
  await bob.page.getByLabel('Mirror my own picture').check();
  await bob.page.getByRole('button', { name: 'Done', exact: true }).click();
  await ownHeight(720);
  await camsShown(alice.page, 2);
  console.log('ok: camera button, and settings applied to the running camera');
  // The picture keeps its shape in the tile at any tile size: whole, not cropped
  const shape = () => bob.page.evaluate(() => [...document.querySelectorAll('.stage .tile video')].map(v => {
    const el = v as HTMLVideoElement, r = el.getBoundingClientRect();
    const scale = Math.min(r.width / el.videoWidth, r.height / el.videoHeight);
    return { fit: getComputedStyle(el).objectFit, inside: el.videoWidth * scale <= r.width + 1 && el.videoHeight * scale <= r.height + 1, box: r.width > 50 && r.height > 50, w: Math.round(r.width), h: Math.round(r.height) };
  }));
  for (const size of [{ width: 1280, height: 800 }, { width: 760, height: 620 }]) {
    await bob.page.setViewportSize(size);
    await camsShown(bob.page, 2);
    let shapes = await shape();
    for (let i = 0; i < 25 && !shapes.every(s => s.box); i++) { await bob.page.waitForTimeout(200); shapes = await shape(); }
    if (process.env.SHOTS_DIR) await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/cams-${size.width}.png` });
    const stage = await bob.page.evaluate(() => { const r = document.querySelector('.stage')!.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    assert.ok(shapes.every(s => s.fit === 'contain' && s.inside && s.box), `cameras whole at ${size.width} wide: ${JSON.stringify(shapes)} stage ${stage}`);
  }
  await bob.page.setViewportSize({ width: 1280, height: 800 });
  assert.equal(await bob.page.locator('.stage .tile:not(.self) video.mirror').count(), 0);
  await alice.page.locator('.stage .status', { hasText: '1 watching' }).waitFor();
  await bob.page.locator('.stage .status', { hasText: '1 watching' }).waitFor();
  if (process.env.SHOTS_DIR) await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/cams.png` });

  // Switching cameras swaps the picture on the running stream. Chromium's second fake camera
  // never delivers frames to an encoder (not even as the first camera), so the viewer is
  // checked after switching there and back.
  const ownCamera = () => alice.page.evaluate(() => ((document.querySelector('.stage .tile.self video') as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].label);
  const firstCamera = await ownCamera();
  const switchTo = async (different: boolean) => {
    await alice.page.locator('.stage').getByRole('button', { name: 'Switch camera' }).click();
    await alice.page.waitForFunction(([was, differs]) => {
      const v = document.querySelector('.stage .tile.self video') as HTMLVideoElement | null;
      const track = (v?.srcObject as MediaStream | null)?.getVideoTracks()[0];
      return !!track && (track.label !== was) === differs && track.readyState === 'live' && v!.videoWidth > 0;
    }, [firstCamera, different] as const, { timeout: 15000 });
    await alice.page.getByRole('button', { name: 'Switch camera' }).and(alice.page.locator(':enabled')).waitFor();
  };
  await switchTo(true);
  const secondCamera = await ownCamera();
  await switchTo(false);
  const fresh = await bob.page.evaluate(n => new Promise<number>(resolve => {
    const v = document.querySelector(`.stage .tile[aria-label*="${n}"] video`) as HTMLVideoElement;
    let count = 0;
    const tick = () => { if (++count >= 8) resolve(count); else v.requestVideoFrameCallback(tick); };
    v.requestVideoFrameCallback(tick);
    setTimeout(() => resolve(count), 12000);
  }), aliceName);
  assert.ok(fresh >= 8, `viewer got ${fresh} new frames after switching cameras`);
  await alice.page.locator('.stage .status', { hasText: '1 watching' }).waitFor();
  assert.equal(await alice.page.locator('.bar.bad').count(), 0);
  console.log(`ok: camera switched while sharing (${firstCamera} to ${secondCamera} and back), viewer kept the stream`);

  // A click enlarges one camera; the statistics show it came through the relay
  await bob.page.locator('.stage .tile', { hasText: aliceName }).click();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 20000 });
  assert.equal(await bob.page.locator('.stage .tile', { hasText: aliceName }).locator('video').count(), 0, 'the enlarged camera is not also in its tile');
  assert.equal(await bob.page.locator('.stage .tile.self video').count(), 1, 'the other tiles keep theirs');
  const camStats = await nerd(bob.page, [/^relayed \(TURN\), reached over TCP/, /^0 direct, 0 through STUN, [1-9]\d* relayed/]);
  const aboveChat = () => bob.page.evaluate(() =>
    document.querySelector('.stage')!.getBoundingClientRect().bottom <= document.querySelector('.logbox')!.getBoundingClientRect().top + 1);
  assert.ok(await aboveChat(), 'Modern: the large camera ends above the chat');
  assert.equal(await bob.page.locator('.spot .pic > video').evaluate(v => getComputedStyle(v).transform), 'none', 'Modern: other people are not mirrored');
  if (process.env.SHOTS_DIR) await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/modern-large.png` });
  await bob.page.getByRole('region', { name: 'Screen share' }).getByRole('button', { name: 'Back to tiles' }).click();
  // Your own camera enlarged is the same window, and follows the mirror setting
  await bob.page.locator('.stage .tile.self').click();
  await bob.page.getByRole('region', { name: 'Screen share' }).getByText('Your camera').waitFor();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 15000 });
  assert.match(await bob.page.locator('.spot .pic > video').evaluate(v => getComputedStyle(v).transform), /^matrix\(-1,/, 'Modern: own camera mirrored when enlarged');
  await bob.page.setViewportSize({ width: 1280, height: 620 });
  assert.ok(await aboveChat(), 'Modern: still above the chat in a short window');
  if (process.env.SHOTS_DIR) await bob.page.screenshot({ path: `${process.env.SHOTS_DIR}/modern-own-short.png` });
  await bob.page.setViewportSize({ width: 1280, height: 800 });
  await bob.page.getByRole('region', { name: 'Screen share' }).getByRole('button', { name: 'Back to tiles' }).click();
  console.log('ok: Modern layout shows cameras in tiles and in the large window');

  // Everyone's cameras off at once keeps Bob's own camera on and drops the others; on again brings them back
  await bob.page.locator('.stage').getByRole('button', { name: 'Hide all cameras' }).click();
  await camsShown(bob.page, 1);
  await alice.page.locator('.stage .status', { hasText: '0 watching' }).waitFor();
  await bob.page.locator('.stage').getByRole('button', { name: 'Show all cameras' }).click();
  await camsShown(bob.page, 2);
  await bob.page.locator('.me').getByRole('button', { name: 'Turn off your camera' }).click();
  await camsShown(alice.page, 1);
  await alice.page.locator('.me').getByRole('button', { name: 'Turn off your camera' }).click();
  await cam.waitFor({ state: 'detached' });

  // The same button in the stacked layout's toolbar
  const layout = async (name: string) => {
    await bob.page.getByTitle('Configure').click();
    await bob.page.getByRole('tab', { name: 'Appearance' }).click();
    await bob.page.getByRole('radio', { name, exact: true }).click();
    await bob.page.getByRole('button', { name: 'Done', exact: true }).click();
  };
  await layout('Stacked');
  await bob.page.locator('.me.toolbar').getByRole('button', { name: 'Turn on your camera' }).click();
  // It plays in the screen sharing window, with that window's controls, and stays above the chat
  const camWindow = bob.page.getByRole('region', { name: 'Screen share' });
  await camWindow.getByText('Your camera').waitFor();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 15000 });
  for (const name of ['Open in a separate window', 'Full screen']) await camWindow.getByRole('button', { name }).waitFor();
  assert.match(await bob.page.locator('.spot .pic > video').evaluate(v => getComputedStyle(v).transform), /^matrix\(-1,/, 'own camera mirrored in the window');
  const clear = () => bob.page.evaluate(() => {
    const tabs = document.querySelector('.chat-tabs')!.getBoundingClientRect().top;
    return [...document.querySelectorAll('.stage.solo, .stage.solo .spot, .stage.solo .tiles')].every(e => e.getBoundingClientRect().bottom <= tabs + 1);
  });
  assert.ok(await clear(), 'the window ends above the chat tabs');
  // A second camera waits in a strip under the window; a click puts it in the window
  await alice.page.locator('.me').getByRole('button', { name: 'Turn on your camera' }).click();
  const stripTile = bob.page.locator('.stage.solo .tiles.strip .tile');
  await stripTile.waitFor({ timeout: 30000 });
  await bob.page.setViewportSize({ width: 1280, height: 620 });
  assert.ok(await clear(), 'still above the chat tabs in a short window');
  await stripTile.click();
  await camWindow.getByText(aliceName).waitFor();
  assert.equal(await bob.page.locator('.spot .pic > video').evaluate(v => getComputedStyle(v).transform), 'none', 'other people are not mirrored');
  await alice.page.locator('.me').getByRole('button', { name: 'Turn off your camera' }).click();
  await camWindow.getByText('Your camera').waitFor({ timeout: 15000 });
  await bob.page.setViewportSize({ width: 1280, height: 800 });
  await bob.page.locator('.me.toolbar').getByRole('button', { name: 'Turn off your camera' }).click();
  await camWindow.waitFor({ state: 'detached' });
  await layout('Modern');
  console.log('ok: stacked layout plays cameras in the screen sharing window');

  await bob.page.evaluate(() => localStorage.removeItem('mumh5.iceDebug'));
  console.log(`ok: cameras of several people at once, in the tiles, through the relay (${camStats.match(/Picture \| [^|]+/)?.[0]})`);
  void liveCams;

  // Mumpeer only hides the address from the other person, also for cameras: they have no mumpeer
  // route, so both sides offer nothing but the relay, and without one there is no camera
  const shareRoute = async (p: Page, route: string, relayAddress?: string) => {
    await p.getByTitle('Settings').click();
    await p.getByRole('tab', { name: 'Screen sharing' }).click();
    await p.getByLabel('Screen sharing connection').selectOption(route);
    if (relayAddress != null) {
      await p.getByLabel('Relay').fill(relayAddress);
      await p.getByLabel('Relay').blur();
    }
    await p.getByRole('button', { name: 'Done', exact: true }).click();
  };
  for (const p of [alice.page, bob.page]) {
    await p.evaluate(() => {
      const Real = window.RTCPeerConnection;
      const made = (window as any).__camPcs = [] as RTCPeerConnection[];
      window.RTCPeerConnection = class extends Real {
        constructor(c?: RTCConfiguration) { super(c); made.push(this); }
      } as typeof RTCPeerConnection;
    });
    await shareRoute(p, 'relay-only');
  }
  await alice.page.locator('.me').getByRole('button', { name: 'Turn on your camera' }).click();
  await camsShown(bob.page, 1);
  for (const p of [alice.page, bob.page]) {
    const pcs = await p.evaluate(() => ((window as any).__camPcs as RTCPeerConnection[]).filter(pc => pc.connectionState !== 'closed')
      .map(pc => ({ policy: pc.getConfiguration().iceTransportPolicy, sdp: pc.localDescription?.sdp ?? '' })));
    assert.equal(pcs.length, 1, 'one camera connection');
    assert.equal(pcs[0].policy, 'relay');
    assert.match(pcs[0].sdp, / typ relay /, 'offers the relay');
    assert.doesNotMatch(pcs[0].sdp, / typ (host|srflx|prflx) /, 'offers no address of its own');
    // A relayed candidate may name the address it was reached from; only the empty one is allowed
    assert.doesNotMatch(pcs[0].sdp, / raddr (?!0\.0\.0\.0 |:: )/, 'no related address either');
  }
  await alice.page.locator('.me').getByRole('button', { name: 'Turn off your camera' }).click();
  await cam.waitFor({ state: 'detached' });
  await shareRoute(alice.page, 'relay-only', '');
  await alice.page.locator('.me').getByRole('button', { name: 'Turn on your camera' }).click();
  await alice.page.getByRole('alert').getByText('Mumpeer only needs a relay for cameras').waitFor();
  assert.equal(await alice.page.locator('.me').getByRole('button', { name: 'Turn on your camera' }).count(), 1, 'the camera stayed off');
  await alice.page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click();
  await shareRoute(alice.page, 'automatic', `http://127.0.0.1:${relayPort}`);
  await shareRoute(bob.page, 'automatic');
  console.log('ok: under Mumpeer only, cameras use nothing but the relay, and none without one');

  // Files directly between two people who both turned it on, much faster than through the server
  for (const p of [alice.page, bob.page]) {
    await p.getByTitle('Settings').click();
    await p.getByRole('tab', { name: 'Chat and files' }).click();
    await p.getByLabel('Files directly between mumh5 users').selectOption('direct');
    await p.getByRole('button', { name: 'Done', exact: true }).click();
  }
  await bob.page.evaluate(() => {
    const seen = (window as any).__fileRoutes = [] as string[];
    new MutationObserver(() => document.querySelectorAll('.media-card .detail').forEach(e => {
      const m = e.textContent?.match(/, (direct|through the relay|through mumpeer)$/);
      if (m && !seen.includes(m[1])) seen.push(m[1]);
    })).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const bulk = Buffer.alloc(8 * 1024 * 1024);
  for (let i = 0; i < bulk.length; i += 65536) crypto.getRandomValues(bulk.subarray(i, i + 65536));
  const bulkName = `direct-${tag}.bin`;
  const bulkPath = path.join(mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-file-')), bulkName);
  writeFileSync(bulkPath, bulk);
  await attach(alice.page.locator('.chat .composer input[type=file]').first(), bulkPath);
  const bobFile = bob.page.locator('.chat .msg .file', { hasText: bulkName });
  await bobFile.waitFor({ timeout: 30000 });
  // A direct route shows both IP addresses: it waits for the receiver, and nothing comes meanwhile,
  // not through the server either
  const connect = bobFile.getByRole('button', { name: 'Allow direct connection' });
  await connect.waitFor({ timeout: 15000 });
  await bobFile.getByText(`${aliceName} can send this directly`).waitFor();
  await bob.page.waitForTimeout(4000);
  await bobFile.getByText('Waiting for you to choose how').waitFor();
  assert.equal(await bobFile.getByRole('progressbar').getAttribute('aria-valuenow'), '0', 'nothing arrived before the receiver chose');
  assert.deepEqual(await bob.page.evaluate(() => (window as any).__fileRoutes), [], 'no direct route before the receiver allows it');
  if (process.env.SHOTS_DIR) await bobFile.screenshot({ path: path.join(process.env.SHOTS_DIR, 'file-direct-ask.png') });
  const started = Date.now();
  await connect.click();
  // About 40 s through the server at its message limit
  await bobFile.locator(`a[download="${bulkName}"]`).waitFor({ timeout: 20000 });
  const took = Date.now() - started;
  assert.deepEqual(await bob.page.evaluate(() => (window as any).__fileRoutes), ['direct']);
  const got = await bob.page.evaluate(async name => {
    const a = document.querySelector(`a[download="${name}"]`) as HTMLAnchorElement;
    const bytes = await (await fetch(a.href)).arrayBuffer();
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  }, bulkName);
  assert.equal(got, createHash('sha256').update(bulk).digest('hex'), 'the file arrived intact');
  console.log(`ok: a file directly between two people who turned it on (8 MB in ${(took / 1000).toFixed(1)} s)`);

  // Details: pieces and the people it came from or went to, with the route; the sender learns it arrived
  const details = (p: Page, name: string) => p.locator('.chat .msg .file', { hasText: name }).getByRole('region', { name: 'Transfer details' });
  await bob.page.getByRole('button', { name: `Transfer details of ${bulkName}` }).click();
  await details(bob.page, bulkName).getByText(/^\d+ of \d+, /).waitFor();
  const fromAlice = details(bob.page, bulkName).locator('li', { hasText: aliceName });
  await fromAlice.getByText('direct, done').waitFor();
  await fromAlice.getByText(/^8\.0 MB \(100%\)/).waitFor();
  await alice.page.getByRole('button', { name: `Transfer details of ${bulkName}` }).click();
  const toBob = details(alice.page, bulkName).locator('li', { hasText: bobName });
  await toBob.getByText('direct, has it').waitFor();
  if (process.env.SHOTS_DIR) {
    await bob.page.locator('.chat .msg .file', { hasText: bulkName }).screenshot({ path: path.join(process.env.SHOTS_DIR, 'file-details-receiver.png') });
    await alice.page.locator('.chat .msg .file', { hasText: bulkName }).screenshot({ path: path.join(process.env.SHOTS_DIR, 'file-details-sender.png') });
  }
  console.log('ok: transfer details on both sides, and the sender sees that it arrived');

  // Only when both turned it on: with alice's off, bob does not even try, and the server carries it
  await alice.page.getByTitle('Settings').click();
  await alice.page.getByRole('tab', { name: 'Chat and files' }).click();
  await alice.page.getByLabel('Files directly between mumh5 users').selectOption('off');
  await alice.page.getByRole('button', { name: 'Done', exact: true }).click();
  await bob.page.evaluate(() => {
    const Real = window.RTCPeerConnection;
    (window as any).__links = 0;
    window.RTCPeerConnection = class extends Real {
      constructor(c?: RTCConfiguration) { super(c); (window as any).__links++; }
    } as typeof RTCPeerConnection;
  });
  const smallName = `server-${tag}.bin`;
  const smallPath = path.join(path.dirname(bulkPath), smallName);
  writeFileSync(smallPath, bulk.subarray(0, 1_000_000));
  await attach(alice.page.locator('.chat .composer input[type=file]').first(), smallPath);
  // Several pieces at the server's pace: the sender sees a progress bar while sending
  await alice.page.getByRole('progressbar', { name: `Sending ${smallName}` }).waitFor({ timeout: 15000 });
  await bob.page.locator('.chat .msg .file', { hasText: smallName }).locator(`a[download="${smallName}"]`).waitFor({ timeout: 30000 });
  assert.equal(await bob.page.evaluate(() => (window as any).__links), 0, 'no link tried');
  await bob.page.getByRole('button', { name: `Transfer details of ${smallName}` }).click();
  await details(bob.page, smallName).locator('li', { hasText: aliceName }).getByText('Mumble server, done').waitFor();
  console.log('ok: with the sender\'s setting off the file goes through the server');

  // Declining the direct connection: no link at all here (no mumpeer in this test), the server carries it
  await alice.page.getByTitle('Settings').click();
  await alice.page.getByRole('tab', { name: 'Chat and files' }).click();
  await alice.page.getByLabel('Files directly between mumh5 users').selectOption('direct');
  await alice.page.getByRole('button', { name: 'Done', exact: true }).click();
  const declinedName = `declined-${tag}.bin`;
  writeFileSync(path.join(path.dirname(bulkPath), declinedName), bulk.subarray(0, 600_000));
  await attach(alice.page.locator('.chat .composer input[type=file]').first(), path.join(path.dirname(bulkPath), declinedName));
  const declinedFile = bob.page.locator('.chat .msg .file', { hasText: declinedName });
  // Fetched on its own for its size, and still held until the receiver answers
  await declinedFile.getByRole('button', { name: 'Decline', exact: true }).waitFor({ timeout: 15000 });
  await bob.page.waitForTimeout(3000);
  assert.equal(await declinedFile.locator(`a[download="${declinedName}"]`).count(), 0, 'an automatic download waits for the answer');
  await declinedFile.getByRole('button', { name: 'Decline', exact: true }).click();
  await declinedFile.getByRole('button', { name: 'Allow direct connection' }).waitFor({ state: 'detached' });
  await declinedFile.locator(`a[download="${declinedName}"]`).waitFor({ timeout: 30000 });
  assert.equal(await bob.page.evaluate(() => (window as any).__links), 0, 'declined: no connection');
  await bob.page.getByRole('button', { name: `Transfer details of ${declinedName}` }).click();
  await details(bob.page, declinedName).locator('li', { hasText: aliceName }).getByText('Direct link declined: Declined by you, so it goes through the Mumble server').waitFor();
  await details(bob.page, declinedName).locator('li', { hasText: aliceName }).getByText('Mumble server, done').waitFor();
  console.log('ok: a declined direct connection falls back to the server');

  // Someone who wants the relay never gets a direct route: without a mumpeer relay on this server
  // (none in this test), the file goes through the Mumble server and no connection is tried
  await alice.page.getByTitle('Settings').click();
  await alice.page.getByRole('tab', { name: 'Chat and files' }).click();
  await alice.page.getByLabel('Files directly between mumh5 users').selectOption('relay');
  await alice.page.getByRole('button', { name: 'Done', exact: true }).click();
  const relayName = `relay-${tag}.bin`;
  writeFileSync(path.join(path.dirname(bulkPath), relayName), bulk.subarray(0, 200_000));
  await attach(alice.page.locator('.chat .composer input[type=file]').first(), path.join(path.dirname(bulkPath), relayName));
  await bob.page.locator('.chat .msg .file', { hasText: relayName }).locator(`a[download="${relayName}"]`).waitFor({ timeout: 30000 });
  assert.equal(await bob.page.evaluate(() => (window as any).__links), 0, 'no direct route to someone who wants the relay');
  // The details say why there was no link
  await bob.page.getByRole('button', { name: `Transfer details of ${relayName}` }).click();
  await details(bob.page, relayName).locator('li', { hasText: aliceName }).getByText('No mumpeer link: No relay announced').waitFor();
  console.log('ok: a sender who wants the relay gets no direct route');

  // Quality, resolution and what to keep, chosen after the source, all reach what is sent
  await alice.page.evaluate(() => {
    const Real = window.RTCPeerConnection;
    const made = (window as any).__pcs = [] as RTCPeerConnection[];
    window.RTCPeerConnection = class extends Real {
      constructor(c?: RTCConfiguration) { super(c); made.push(this); }
    } as typeof RTCPeerConnection;
    // The test screen is 720 high unless asked for more, which would leave nothing to shrink
    const capture = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = o => capture({ ...o, video: { ...(o?.video as MediaTrackConstraints), width: 1920, height: 1080 } });
  });
  let sourceHeight = 0;
  await shareBtn.click();
  await pickAndStart(async () => {
    sourceHeight = await alice.page.evaluate(() => (document.querySelector('.preview video') as HTMLVideoElement).videoHeight);
    await picker.getByLabel('Quality').selectOption('high');
    await picker.getByLabel('Resolution').selectOption('720');
    await picker.getByLabel('Optimize for').selectOption('motion');
  });
  await watch.click();
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 20000 });
  const sent = await alice.page.evaluate(() => {
    const sender = ((window as any).__pcs as RTCPeerConnection[]).flatMap(pc => pc.getSenders()).find(s => s.track?.kind === 'video')!;
    const params = sender.getParameters(), track = sender.track!;
    return { keep: params.degradationPreference, fps: params.encodings[0].maxFramerate, scale: params.encodings[0].scaleResolutionDownBy!,
      hint: track.contentHint, capture: track.getSettings().frameRate!, height: track.getSettings().height };
  });
  assert.deepEqual([sent.keep, sent.fps, sent.hint, sent.height], ['maintain-framerate', 60, 'motion', sourceHeight], JSON.stringify(sent));
  assert.ok(sent.capture > 30, `captured fast enough for High: ${sent.capture}`);
  assert.ok(sourceHeight > 720, `a source taller than the cap: ${sourceHeight}`);
  assert.ok(Math.abs(sent.scale - Math.max(1, sourceHeight / 720)) < 0.01, `scaled to 720p: ${JSON.stringify(sent)}`);
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement).videoHeight <= 721, null, { timeout: 15000 });
  console.log(`ok: resolution, frame rate and motion mode apply (${sourceHeight} high source, ${JSON.stringify(sent)})`);
  // The running share takes other choices and another picture; the viewer stays connected
  const state = () => alice.page.evaluate(() => {
    const pcs = ((window as any).__pcs as RTCPeerConnection[]).filter(pc => pc.connectionState !== 'closed');
    const sender = pcs.flatMap(pc => pc.getSenders()).find(s => s.track?.kind === 'video')!;
    const params = sender.getParameters();
    return { connections: pcs.length, track: sender.track!.id, live: sender.track!.readyState, hint: sender.track!.contentHint,
      capture: sender.track!.getSettings().frameRate!, keep: params.degradationPreference, fps: params.encodings[0].maxFramerate, scale: params.encodings[0].scaleResolutionDownBy! };
  });
  const change = async (choose: () => Promise<unknown>, confirm = 'Apply') => {
    await alice.page.locator('.stage').getByRole('button', { name: 'Change', exact: true }).first().click();
    const dialog = alice.page.getByRole('dialog', { name: 'Change your screen share' });
    await choose();
    await alice.page.getByRole('dialog', { name: 'Change your screen share' }).getByRole('button', { name: confirm, exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
  };
  const changeDialog = alice.page.getByRole('dialog', { name: 'Change your screen share' });
  const viewerFrames = () => bob.page.evaluate(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames);
  const original = await state();
  await change(() => changeDialog.getByLabel('Quality').selectOption('low'), 'Cancel');
  assert.deepEqual(await state(), original, 'Cancel changes nothing');
  await change(async () => {
    await changeDialog.getByLabel('Quality').selectOption('low');
    await changeDialog.getByLabel('Resolution').selectOption('full');
    await changeDialog.getByLabel('Optimize for').selectOption('detail');
  });
  await alice.page.waitForTimeout(500);
  const slower = await state();
  assert.deepEqual([slower.connections, slower.track, slower.keep, slower.hint, slower.fps, slower.scale], [1, original.track, 'maintain-resolution', 'detail', 30, 1], JSON.stringify(slower));
  assert.ok(slower.capture <= 30, `slowed: ${slower.capture}`);
  await bob.page.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement).videoHeight > 721, null, { timeout: 20000 });
  await change(async () => {
    await changeDialog.getByLabel('Quality').selectOption('high');
    for (let i = 0; i < 6 && !(await changeDialog.locator('.sources button').count()); i++) {
      await changeDialog.locator('.sources button').first().waitFor({ timeout: 10000 }).catch(() => changeDialog.getByRole('button', { name: 'Refresh' }).click());
    }
    await changeDialog.locator('.sources button').first().click();
    await alice.page.waitForFunction(() => (document.querySelector('.preview video') as HTMLVideoElement).srcObject !== null);
    await alice.page.waitForTimeout(1000);
  });
  await alice.page.waitForTimeout(500);
  const other = await state();
  assert.notEqual(other.track, original.track, 'a new capture is sent');
  assert.deepEqual([other.connections, other.live, other.fps], [1, 'live', 60], JSON.stringify(other));
  assert.ok(other.capture > 30, `faster again: ${other.capture}`);
  const had = await viewerFrames();
  await bob.page.waitForFunction(n => (document.querySelector('.spot .pic > video') as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames > n + 20, had, { timeout: 20000 });
  assert.equal(await view.getByRole('slider', { name: 'Stream volume' }).count(), 0, 'no volume control without sound');
  console.log('ok: source and quality change while sharing, the viewer keeps the connection');
  // Sound added to the running share reaches the same connection, where the system offers it
  await alice.page.locator('.stage').getByRole('button', { name: 'Change', exact: true }).first().click();
  // The fake devices hide PipeWire's virtual microphone, so a tone stands in for what it records
  await alice.page.evaluate(() => {
    const media = navigator.mediaDevices;
    const list = media.enumerateDevices.bind(media), open = media.getUserMedia.bind(media);
    media.enumerateDevices = async () => [...await list(),
      { kind: 'audioinput', deviceId: 'e2e-share-mic', groupId: '', label: 'mumh5 screen share audio' } as MediaDeviceInfo];
    media.getUserMedia = async c => {
      if (!JSON.stringify(c?.audio ?? '').includes('e2e-share-mic')) return open(c);
      const ctx = new AudioContext(), tone = ctx.createOscillator(), out = ctx.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      await ctx.resume();
      return out.stream;
    };
  });
  const soundSelect = changeDialog.getByLabel('Sound');
  await alice.page.waitForTimeout(1000);
  if (await soundSelect.isEnabled()) {
    await soundSelect.selectOption('all');
    await changeDialog.getByRole('button', { name: 'Apply' }).click();
    await view.getByRole('slider', { name: 'Stream volume' }).waitFor({ timeout: 20000 });
    assert.equal((await state()).connections, 1);
    await change(() => changeDialog.getByLabel('Sound').selectOption(''));
    await alice.page.waitForFunction(() => ((window as any).__pcs as RTCPeerConnection[]).filter(pc => pc.connectionState !== 'closed').every(pc => pc.getSenders().every(s => s.track?.kind !== 'audio')));
    console.log('ok: sound added and removed while sharing');
  } else {
    await changeDialog.getByRole('button', { name: 'Cancel' }).click();
    console.log('skipped: no screen share sound on this system');
  }
  await alice.page.locator('.me').getByRole('button', { name: 'Stop sharing your screen' }).click();
  await watch.waitFor({ state: 'detached' });

  // A sharer who disconnects takes the stream with them
  await shareBtn.click();
  await pickAndStart();
  await watch.waitFor();
  await alice.page.getByTitle('Disconnect').click();
  await watch.waitFor({ state: 'detached' });
  console.log('ok: disconnecting ends the stream');

  // Sounds: the sharer hears the stream start and stop and viewers come and go; the channel hears streams start and stop
  const sounds = (p: Page) => p.evaluate(() => [...((window as any).__mumh5Sounds ?? [])] as string[]);
  const heardA = await sounds(alice.page), heardB = await sounds(bob.page);
  for (const ev of ['shareStarted', 'viewerJoined', 'viewerLeft', 'shareStopped']) assert.ok(heardA.includes(ev), `sharer hears ${ev}: ${heardA}`);
  for (const ev of ['shareStarted', 'shareStopped']) assert.ok(heardB.includes(ev), `viewer hears ${ev}: ${heardB}`);
  console.log('ok: sounds for streams and viewers');

  console.log('SHARE E2E PASSED');
} finally {
  for (const c of cleanup) c();
  await alice.app.close().catch(() => {});
  await bob.app.close().catch(() => {});
}
