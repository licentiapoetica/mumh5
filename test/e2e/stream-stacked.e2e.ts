// Streams in the stacked layout: they follow the media player's rules. The picture has a height of
// its own, the handle at the chat sizes it, and the chat stays where it is when a stream comes or
// goes. The separate window has the stream's controls, menu and statistics.
//   npm run build && MUMBLE_TEST_HOST=localhost:64739 npm run test:e2e:stream
import './english.ts';
import { _electron as electron, type Locator, type Page } from 'playwright-core';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const target = process.env.MUMBLE_TEST_HOST;
if (!target) {
  console.log('MUMBLE_TEST_HOST not set, skipping');
  process.exit(0);
}
const [host, port] = target.split(':');
const root = path.resolve(import.meta.dirname, '../..');
const { ELECTRON_RUN_AS_NODE, WAYLAND_DISPLAY, ...env } = process.env;
const tag = Date.now() % 100000;
const shots = process.env.SHOTS_DIR;

async function start(name: string) {
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [root, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-'))}`, '--ozone-platform=x11',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-audio-output'],
    env: { ...env, XDG_SESSION_TYPE: 'x11' } as Record<string, string>
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => console.log(`[${name}]`, e.message));
  await page.setViewportSize({ width: 1100, height: 1120 });
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Show servers' }).click();
  await page.getByTitle('Add a server').click();
  await page.getByLabel('Address').fill(host);
  await page.getByLabel('Port').fill(port);
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await page.getByText(/Connected/).first().waitFor();
  return { app, page };
}
const box = async (l: Locator) => (await l.boundingBox())!;
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= 2, `${what}: ${a} and ${b}`);
async function until(fn: () => Promise<boolean>, what: () => string) {
  for (const end = Date.now() + 10000; !(await fn());) {
    if (Date.now() > end) assert.fail(`Timed out: ${what()}`);
    await new Promise(r => setTimeout(r, 50));
  }
}

const aliceName = `stream-a-${tag}`, bobName = `stream-b-${tag}`;
const [alice, bob] = await Promise.all([start(aliceName), start(bobName)]);
try {
  const page = bob.page;
  const log = () => box(page.locator('.logbox')), tree = () => box(page.locator('.stack > .tree')), pic = () => box(page.locator('.stage.solo .pic-box'));
  const view = page.getByRole('region', { name: 'Screen share' });
  const handle = page.getByRole('separator', { name: 'Height of the stream' });
  const listHandle = page.getByRole('separator', { name: 'Resize channel list' });
  const camera = (p: Page, on: boolean) => p.locator('.me').getByRole('button', { name: on ? 'Turn on your camera' : 'Turn off your camera' }).click();
  const drag = async (h: Locator, by: number) => {
    const b = await box(h);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + by, { steps: 5 });
    await page.mouse.up();
  };
  const chatAt = async (y: number, when: string) => { let now = 0; await until(async () => Math.abs((now = (await log()).y) - y) <= 2, () => `the chat stays ${when}: ${now}, not ${y}`); };
  const playing = (p: Page = page) => p.waitForFunction(() => (document.querySelector('.pic > video') as HTMLVideoElement | null)?.videoWidth! > 0);

  // The list gives what it can spare, so the chat stays when a stream starts
  await drag(listHandle, 540);
  const before = { tree: await tree(), log: await log() };
  const art = page.locator('.chat > .background-art');
  const top = before.log.y;
  // Once: a note that streams show each other's IP address
  const agree = (p: Page) => p.getByRole('button', { name: 'Continue' }).click();
  await camera(alice.page, true);
  await agree(alice.page);
  await page.locator('.sidebar').getByRole('button', { name: `Watch the camera of ${aliceName}`, exact: true }).click();
  await agree(page);
  await playing();
  await chatAt(top, 'when a stream starts');
  near((await log()).height, before.log.height, 'the chat keeps its height');
  assert.ok((await tree()).height < before.tree.height - 300, 'the list gave the room');
  if (shots) await page.screenshot({ path: `${shots}/stream.png` });
  if (await art.count()) near((await box(art)).y, (await box(page.locator('.stage.solo'))).y + (await box(page.locator('.stage.solo'))).height, 'the background starts under the stream');
  console.log('ok: a stream takes its room from the list, not from the chat');

  // The handle at the chat sizes the picture; the list does not move
  const was = { pic: await pic(), tree: await tree(), log: await log() };
  const h = await box(handle);
  assert.ok(Math.abs(h.y - was.log.y) < 8, `the handle is at the chat: ${h.y}, ${was.log.y}`);
  await drag(handle, -60);
  near((await pic()).height, was.pic.height - 60, 'the picture gives');
  near((await log()).height, was.log.height + 60, 'the chat gets it');
  near((await tree()).height, was.tree.height, 'the list stays');
  await drag(handle, 900);
  near((await log()).height, 124, 'the shortest chat');
  await handle.dblclick();
  await chatAt(top, 'after resetting the picture');
  console.log('ok: the handle at the chat sizes the stream');

  // A second camera waits under the picture; the chat stays and the handle is still at it
  await camera(page, true);
  await page.locator('.stage.solo .tiles.strip .tile').waitFor();
  await chatAt(top, 'with a second camera');
  assert.ok(Math.abs((await box(handle)).y - (await log()).y) < 8, 'the handle is under the other cameras');
  if (shots) await page.screenshot({ path: `${shots}/strip.png` });
  await camera(page, false);
  await page.locator('.stage.solo .tiles.strip').waitFor({ state: 'detached' });
  await chatAt(top, 'without the second camera');
  await view.getByText(aliceName).waitFor();

  // The separate window: controls, the menu and the statistics are there too
  await page.locator('.pic > video').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Stats for nerds' }).or(page.getByRole('menuitemcheckbox', { name: 'Stats for nerds' })).click();
  const statsIn = (p: Page) => p.getByRole('status', { name: 'Stream statistics' });
  await statsIn(page).getByText(/^\d+x\d+/).waitFor();
  const opened = bob.app.waitForEvent('window');
  await view.getByRole('button', { name: 'Open in a separate window' }).click();
  const win = await opened;
  win.setDefaultTimeout(20000);
  win.on('pageerror', e => console.log('[stream window]', e.message));
  await playing(win);
  await statsIn(win).getByText(/^\d+x\d+/).waitFor();
  await statsIn(win).getByText(/^\d+ kbit\/s$/).first().waitFor();
  assert.equal(await statsIn(page).count(), 0, 'the statistics moved along');
  await chatAt(top, 'with the stream in a window');
  assert.ok(Math.abs((await box(listHandle)).y - (await log()).y) < 8, 'the list sizes the chat now');
  if (shots) { await win.screenshot({ path: `${shots}/window.png` }); await page.screenshot({ path: `${shots}/popped.png` }); }
  await statsIn(win).getByRole('button', { name: 'Close statistics' }).click();
  await statsIn(win).waitFor({ state: 'detached' });
  await win.locator('.pic > video').click({ button: 'right', position: { x: 700, y: 300 } });
  assert.equal(await page.getByRole('menu').count(), 0, 'the menu is in the window only');
  await win.getByRole('menuitem', { name: 'Stats for nerds' }).or(win.getByRole('menuitemcheckbox', { name: 'Stats for nerds' })).click();
  await statsIn(win).waitFor();
  await win.getByRole('menu').waitFor({ state: 'detached' });
  await win.getByRole('button', { name: 'Full screen' }).click();
  await win.waitForFunction(() => document.fullscreenElement?.classList.contains('spot'));
  await win.evaluate(() => document.exitFullscreen());
  await win.waitForFunction(() => !document.fullscreenElement);
  await win.locator('.pic > video').click({ button: 'right', position: { x: 700, y: 300 } });
  const closed = win.waitForEvent('close');
  await win.getByRole('menuitem', { name: 'Bring back' }).click().catch(e => { if (!win.isClosed()) throw e; });
  await closed;
  await playing();
  await statsIn(page).waitFor();
  await chatAt(top, 'with the stream back');
  console.log('ok: the separate window has the controls, the menu and the statistics');

  // Stopping from the window ends watching, and the window closes with the stream
  const again = bob.app.waitForEvent('window');
  await view.getByRole('button', { name: 'Open in a separate window' }).click();
  const second = await again;
  const ended = second.waitForEvent('close');
  await playing(second);
  await second.getByRole('button', { name: 'Stop watching' }).click().catch(e => { if (!second.isClosed()) throw e; });
  await ended;
  await page.locator('.stage.solo').waitFor({ state: 'detached' });
  await chatAt(top, 'after the stream');
  near((await tree()).height, before.tree.height, 'the list has its room back');
  console.log('ok: the chat and the list are as before the stream');

  // A short window: the picture and the list give way, the chat and the message box stay in view
  await camera(alice.page, false);
  await camera(page, true);
  await playing();
  await chatAt(top, 'with your own camera');
  for (const [width, height] of [[1100, 620], [600, 700]] as const) {
    await page.setViewportSize({ width, height });
    await until(async () => (await log()).height >= 124, () => 'some chat');
    const composer = await box(page.locator('.composer'));
    assert.ok(composer.y + composer.height <= height + 1, `the message box stays in view at ${height}`);
    assert.ok((await pic()).height >= 119, 'some of the picture');
  }
  await page.setViewportSize({ width: 1100, height: 1120 });
  await camera(page, false);
  await page.locator('.stage.solo').waitFor({ state: 'detached' });
  await chatAt(top, 'at the end');
  console.log('ok: short windows');
  console.log('STREAM E2E PASSED');
} catch (e) {
  if (shots) await bob.page.screenshot({ path: `${shots}/failed.png` }).catch(() => {});
  throw e;
} finally {
  await Promise.all([alice.app.close(), bob.app.close()]);
}
