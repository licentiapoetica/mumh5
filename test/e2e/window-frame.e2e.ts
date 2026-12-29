// The theme plugin window frame in the built desktop app: frameless and transparent windows, the
// caption controls, popups and data-window-state. Requires a window manager on Linux.
// MUMH5_E2E_WAYLAND=1 runs it as a native Wayland client; WAYLAND_DISPLAY must name a compositor
// (headless: kwin_wayland --virtual with its own XDG_RUNTIME_DIR and D-Bus).
import './english.ts';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IdentityStore } from '../../electron/identity-store.ts';

const wayland = process.platform === 'linux' && process.env.MUMH5_E2E_WAYLAND === '1';
const root = path.resolve(import.meta.dirname, '../..');
const profile = await mkdtemp(path.join(tmpdir(), 'mumh5-window-frame-'));
await new IdentityStore(profile).finishSetup();
const { ELECTRON_RUN_AS_NODE, VITE_DEV_SERVER_URL, ...env } = process.env;
const launch = () => electron.launch({
  executablePath: electronPath as unknown as string,
  args: [root, `--user-data-dir=${profile}`, ...(process.platform === 'linux' ? (wayland ? ['--ozone-platform=wayland'] : ['--ozone-platform=x11']) : []), '--disable-audio-output'],
  env: env as Record<string, string>
});
let app = await launch();

// A plugin as small as a frame needs: two variants, a rounded frame and a transparent caption
const plugin = (manifest: Record<string, unknown>, css = '') => ({
  name: `${manifest.id}.mumh5-theme.css`,
  mimeType: 'text/css',
  buffer: Buffer.from(`/* mumh5-theme-plugin\n${JSON.stringify({ version: 1, ...manifest })}\n*/\n${css}`)
});
const framePlugin = plugin({
  id: 'frame', name: 'Frame', desktopFrame: 'custom', transparentBackground: true,
  variants: [{ id: 'one', name: 'Frame one', note: '', light: false }, { id: 'two', name: 'Frame two', note: '', light: false }]
}, `:scope[data-theme^="plugin:frame:"] .app-frame { border-radius: 48px !important; overflow: clip; }
:scope[data-theme^="plugin:frame:"] .app-frame[data-window-state="maximized"] { --frame-edge: screen; }
:scope[data-theme^="plugin:frame:"] .window-caption { background: transparent; }`);
const guestPlugin = (desktopFrame?: string) => plugin({ id: 'guest', name: 'Guest', desktopFrame,
  variants: [{ id: 'ink', name: 'Guest ink', note: '', light: false }] }, '.window-caption { --guest-caption: #123456; }');

try {
  const page = await app.firstWindow();
  const appFrame = page.locator('.app-frame');
  const caption = page.locator('.window-caption');
  const configure = page.getByRole('button', { name: 'Configure', exact: true });
  const frame = (on = app) => on.evaluate(async ({ BaseWindow, WebContentsView }) => {
    // While the frame switches, the page moves from the old window to the new one
    // Popups are views in windows too; theirs start as about:blank
    const isMain = (v: unknown) => v instanceof WebContentsView && v.webContents.getURL() !== 'about:blank';
    const find = () => BaseWindow.getAllWindows().find(w => !w.isDestroyed() && w.contentView.children.some(isMain));
    let main = find();
    for (let attempt = 0; !main && attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      main = find();
    }
    if (!main) throw new Error('No window holds the page');
    const view = main.contentView.children.find(isMain) as Electron.WebContentsView;
    return {
      id: main.id, contents: view.webContents.id, maximized: main.isMaximized(), minimized: main.isMinimized(),
      visible: main.isVisible(), fullscreen: main.isFullScreen()
    };
  });
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('The native window did not change state');
  };
  const windowState = (state: string) =>
    page.waitForFunction(s => document.querySelector<HTMLElement>('.app-frame')?.dataset.windowState === s, state);

  await configure.waitFor();
  const native = await frame();
  assert.equal(await caption.count(), 0);
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'system');
  // The app announces its windows; one that nobody announced does not open
  assert.equal(await page.evaluate(() => window.open('', 'mumh5-roles')), null);
  const [settings] = await Promise.all([app.waitForEvent('window'), configure.click()]);
  const importPlugin = async (file: ReturnType<typeof plugin>) => {
    await settings.getByRole('tab', { name: 'Plugins', exact: true }).click();
    await settings.getByLabel('Import theme plugin file').setInputFiles(file);
    await settings.getByRole('status').filter({ hasText: /installed\./ }).waitFor();
    await settings.getByRole('tab', { name: 'Appearance' }).click();
  };

  // A frameless, transparent plugin: a new native window around the same app session
  await importPlugin(framePlugin);
  await settings.getByRole('radio', { name: 'Frame one', exact: true }).click();
  await caption.waitFor();
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'transparent');
  assert.equal(await appFrame.getAttribute('data-window-state'), 'normal');
  const frameless = await frame();
  assert.notEqual(frameless.id, native.id);
  assert.equal(frameless.contents, native.contents);
  await settings.getByRole('radio', { name: 'Frame two', exact: true }).click();
  assert.equal((await frame()).id, frameless.id, 'variants of one plugin share the window');
  await settings.getByRole('radio', { name: 'Dark', exact: true }).click();
  await caption.waitFor({ state: 'detached' });
  assert.equal((await frame()).contents, native.contents);

  // Without desktopFrame the system frame stays; custom draws the caption without transparency
  await importPlugin(guestPlugin());
  await settings.getByRole('radio', { name: 'Guest ink', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'plugin:guest:ink');
  assert.equal(await caption.count(), 0);
  await importPlugin(guestPlugin('custom'));
  await caption.waitFor();
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'custom');
  assert.equal(await caption.evaluate(el => getComputedStyle(el).getPropertyValue('--guest-caption').trim()), '#123456');
  assert.equal((await frame()).contents, native.contents);
  await importPlugin(guestPlugin());
  await caption.waitFor({ state: 'detached' });

  await settings.getByRole('radio', { name: 'Frame one', exact: true }).click();
  await caption.waitFor();
  // The creator previews a draft; the frame follows the saved theme, so the window is not replaced
  const framed = await frame();
  const [creator] = await Promise.all([app.waitForEvent('window'), settings.getByRole('button', { name: 'Create theme', exact: true }).click()]);
  await creator.getByRole('button', { name: 'Close theme creator' }).click();
  await settings.getByRole('button', { name: 'Create theme', exact: true }).waitFor();
  assert.equal((await frame()).id, framed.id, 'the theme creator keeps the main window');
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'transparent');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  console.log('ok: plugins choose the system, custom or transparent frame');

  // Popups opened afterwards get the frame and controls of their own
  const [popup] = await Promise.all([app.waitForEvent('window'), configure.click()]);
  const popupFrame = popup.locator('.popup-frame[data-window-frame="transparent"]');
  const popupCaption = popupFrame.locator('.window-caption');
  await popupCaption.waitFor();
  assert.equal(await popupFrame.locator('.backdrop').evaluate(el =>
    el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top), 0,
  'the popup content starts directly under its own caption');
  assert.equal(await popupFrame.getAttribute('data-window-state'), 'normal');
  await popupCaption.getByRole('button', { name: 'Maximize window' }).click();
  await popupCaption.getByRole('button', { name: 'Restore window size' }).waitFor();
  assert.equal(await popupFrame.getAttribute('data-window-state'), 'maximized');
  assert.equal((await frame()).maximized, false, 'the popup caption controls only its own window');
  await popupCaption.getByRole('button', { name: 'Restore window size' }).click();
  await popupCaption.getByRole('button', { name: 'Maximize window' }).waitFor();
  await Promise.all([popup.waitForEvent('close'), popupCaption.getByRole('button', { name: 'Close window' }).click()]);
  await configure.waitFor();
  console.log('ok: popups in the plugin frame');

  // Dialogs of the main window start below the caption, so their close buttons are not under it
  await page.keyboard.press('F1');
  const backdrop = page.locator('.backdrop');
  await backdrop.waitFor();
  const captionBottom = await caption.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
  assert.ok(captionBottom > 0);
  assert.equal(await backdrop.evaluate(el => Math.round(el.getBoundingClientRect().top)), captionBottom);
  await page.keyboard.press('Escape');
  await backdrop.waitFor({ state: 'detached' });
  await page.evaluate(top => {
    const sample = document.createElement('div');
    sample.className = 'html';
    sample.id = 'caption-overlay-sample';
    sample.style.cssText = `position: fixed; top: ${top + 1}px; left: 20px; z-index: 102`;
    const field = document.createElement('input');
    field.value = 'Sample text';
    const picture = document.createElement('img');
    picture.src = new URL('icon.png', location.href).href;
    sample.append(field, picture);
    document.getElementById('app')!.append(sample);
  }, captionBottom);
  const sample = page.locator('#caption-overlay-sample');
  await sample.locator('input').click({ button: 'right', position: { x: 8, y: 1 } });
  const contextMenu = page.getByRole('menu');
  await contextMenu.waitFor();
  // The menu slides in from 3px higher
  await contextMenu.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  assert.ok((await contextMenu.boundingBox())!.y >= captionBottom + 4, 'context menu clears the drag region');
  await page.keyboard.press('Escape');
  await contextMenu.waitFor({ state: 'detached' });
  await sample.locator('img').evaluate((picture: HTMLImageElement) => picture.click());
  const viewer = page.locator('.viewer');
  await viewer.waitFor();
  assert.equal((await viewer.boundingBox())!.y, captionBottom, 'image viewer clears the drag region');
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  await sample.evaluate(el => el.remove());
  console.log('ok: dialogs below the caption');

  // Transparent: the desktop shows where the plugin leaves the window clear
  const png = await app.evaluate(async ({ BaseWindow, WebContentsView }) => {
    const view = BaseWindow.getAllWindows().flatMap(w => w.contentView.children)
      .find(v => v instanceof WebContentsView && v.webContents.getURL() !== 'about:blank') as Electron.WebContentsView;
    return (await view.webContents.capturePage()).toPNG().toString('base64');
  });
  const alpha = await page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const opacity = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3];
    const right = image.width - 1, bottom = image.height - 1;
    return [opacity(0, 0), opacity(right, 0), opacity(0, bottom), opacity(right, bottom), opacity(right / 2, bottom / 2)];
  }, png);
  assert.deepEqual(alpha, [0, 0, 0, 0, 255], 'the rounded corners are clear');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)');
  console.log('ok: transparent window');

  // The Window frame setting overrides the theme; the Window corner group overrides the plugin's rounding
  const [prefs] = await Promise.all([app.waitForEvent('window'), configure.click()]);
  await prefs.getByRole('tab', { name: 'Appearance' }).click();
  const frameChoice = (name: string) => prefs.getByRole('group', { name: 'Window frame' }).getByRole('button', { name, exact: true });
  const radius = () => appFrame.evaluate(el => getComputedStyle(el).borderTopLeftRadius);
  const windowCorner = (value: number) => prefs.locator('#corner-window').evaluate((el: HTMLInputElement, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  // The open Settings window moves into the new frame too, with its page kept
  const prefsCaption = prefs.locator('.popup-frame .window-caption');
  await prefsCaption.waitFor();
  await prefs.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });
  await frameChoice('System').click();
  await caption.waitFor({ state: 'detached' });
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'system');
  await prefsCaption.waitFor({ state: 'detached' });
  await frameChoice('From theme').click();
  await caption.waitFor();
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'transparent');
  await prefs.locator('.popup-frame[data-window-frame="transparent"] .window-caption').waitFor();
  assert.ok(await prefs.evaluate(() => (window as unknown as { kept?: boolean }).kept), 'the settings page was not reloaded');
  assert.equal(await prefs.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close', exact: true }).count(), 0);
  assert.equal(await radius(), '48px');
  await windowCorner(10);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-frame')!).borderTopLeftRadius === '10px');
  assert.equal(await appFrame.evaluate(el => getComputedStyle(el.parentElement!).clipPath), 'inset(0px round 10px)',
    'the rounded window also clips dialogs outside the frame');
  await windowCorner(0);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-frame')!).borderTopLeftRadius === '48px');
  // A built-in scheme gets a frame only from the setting
  await prefs.getByRole('button', { name: /^Show all \d+ color schemes$/ }).click();
  await prefs.getByRole('radio', { name: 'Dark', exact: true }).click();
  await caption.waitFor({ state: 'detached' });
  await frameChoice('App').click();
  await caption.waitFor();
  assert.equal(await appFrame.getAttribute('data-window-frame'), 'custom');
  await frameChoice('See-through').click();
  await page.locator('.app-frame[data-window-frame="transparent"]').waitFor();
  await windowCorner(10);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-frame')!).borderTopLeftRadius === '10px');
  await windowCorner(0);
  assert.equal(await radius(), '0px');
  await frameChoice('From theme').click();
  await caption.waitFor({ state: 'detached' });
  await prefs.getByRole('radio', { name: 'Frame one', exact: true }).click();
  await caption.waitFor();
  await page.locator('.app-frame[data-window-frame="transparent"]').waitFor();
  await prefs.getByRole('button', { name: 'Done', exact: true }).click();
  await configure.waitFor();
  console.log('ok: window frame and corners from settings');

  // Window state for plugins, and the native actions behind the caption
  await caption.getByRole('button', { name: 'Maximize window' }).click();
  await caption.getByRole('button', { name: 'Restore window size' }).waitFor();
  assert.equal((await frame()).maximized, true);
  await windowState('maximized');
  assert.equal(await appFrame.evaluate(el => getComputedStyle(el).getPropertyValue('--frame-edge').trim()), 'screen');
  await caption.getByRole('button', { name: 'Restore window size' }).click();
  await caption.getByRole('button', { name: 'Maximize window' }).waitFor();
  assert.equal((await frame()).maximized, false);
  await windowState('normal');

  // HTML fullscreen, as used by video and screen sharing
  await page.evaluate(() => {
    const target = document.querySelector('.app-frame')!;
    const button = document.createElement('button');
    button.textContent = 'Test fullscreen';
    button.onclick = () => { void target.requestFullscreen(); };
    target.append(button);
  });
  await page.getByRole('button', { name: 'Test fullscreen' }).click();
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('app-frame'));
  await waitFor(async () => (await frame()).fullscreen);
  await windowState('fullscreen');
  const fullscreenId = (await frame()).id;
  await page.evaluate(() => window.mumh5Native!.windowFrame.setMode('custom'));
  assert.equal((await frame()).id, fullscreenId, 'the frame stays until fullscreen ends');
  await page.evaluate(() => document.exitFullscreen());
  await page.locator('.app-frame[data-window-frame="custom"]').waitFor();
  assert.notEqual((await frame()).id, fullscreenId);
  await page.evaluate(() => window.mumh5Native!.windowFrame.setMode('transparent'));
  await page.locator('.app-frame[data-window-frame="transparent"]').waitFor();
  await windowState('normal');

  await caption.getByRole('button', { name: 'Minimize window' }).click();
  await waitFor(async () => (await frame()).minimized);
  // A frame change waits while minimized (a new window cannot go to the taskbar minimized) and
  // happens when the window comes back
  const minimizedWindow = await frame();
  await page.evaluate(() => window.mumh5Native!.windowFrame.setMode('custom'));
  await new Promise(resolve => setTimeout(resolve, 500));
  const waiting = await frame();
  assert.equal(waiting.id, minimizedWindow.id, 'a minimized window keeps its frame');
  assert.ok(waiting.minimized);
  await page.evaluate(() => window.mumh5Native!.showWindow());
  await waitFor(async () => (await frame()).id !== minimizedWindow.id);
  await waitFor(async () => { const now = await frame(); return now.visible && !now.minimized; });
  await page.locator('.app-frame[data-window-frame="custom"]').waitFor();
  const restored = await frame();
  await page.evaluate(() => window.mumh5Native!.windowFrame.setMode('transparent'));
  await waitFor(async () => (await frame()).id !== restored.id);
  await page.locator('.app-frame[data-window-frame="transparent"]').waitFor();
  if (process.platform !== 'darwin') {
    await caption.getByRole('button', { name: 'Maximize window' }).click();
    await windowState('maximized');
    await caption.getByRole('button', { name: 'Close window' }).click();
    await waitFor(async () => !(await frame()).visible);
    for (const mode of ['custom', 'transparent'] as const) {
      await page.evaluate(mode => window.mumh5Native!.windowFrame.setMode(mode), mode);
      await page.locator(`.app-frame[data-window-frame="${mode}"]`).waitFor();
      assert.equal((await frame()).visible, false, 'a frame change keeps the window hidden');
    }
    await page.evaluate(() => window.mumh5Native!.showWindow());
    await windowState('maximized');
    assert.ok((await frame()).maximized, 'showing the app restores the maximized state');
  } else {
    const closed = page.waitForEvent('close');
    await caption.getByRole('button', { name: 'Close window' }).click();
    await closed;
  }
  console.log('ok: minimize and close');

  // The next start opens the frame the theme wants at once, without a framed window first
  await app.close();
  app = await launch();
  const again = await app.firstWindow();
  const first = await frame();
  await again.locator('.window-caption').waitFor();
  assert.equal(await again.locator('.app-frame').getAttribute('data-window-frame'), 'transparent');
  await again.getByRole('button', { name: 'Configure', exact: true }).waitFor();
  assert.equal((await frame()).id, first.id, 'the first window keeps its frame');
  console.log('ok: the frame is kept for the next start');
  console.log('WINDOW FRAME E2E PASSED');
} finally {
  await app.close();
  await rm(profile, { recursive: true, force: true });
}
