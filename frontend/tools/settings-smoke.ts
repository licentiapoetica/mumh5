import { chromium, type Page } from 'playwright-core';
const base = Bun.env.MUMH5_TEST_URL ?? 'http://127.0.0.1:18080';
const browser = await chromium.launch({ executablePath: Bun.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-gpu', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
context.setDefaultTimeout(10000);
const errors: string[] = [];
const require = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
async function oneSettings(page: Page) {
 const button = page.getByRole('button', { name: 'Settings', exact: true });
 for (let n = 0; n < 50; n++) { if (await button.count() === 1 && await button.isVisible()) {
   const navigation = page.getByRole('group', { name: 'App navigation', exact: true });
   require(await navigation.count() === 1, 'Duplicate navigation controls');
   require(await navigation.getByRole('button').count() === 2, 'Home and Settings must be adjacent');
   require(await navigation.getByRole('button').last().getAttribute('aria-label') === 'Settings', 'Settings is not next to Home');
   return;
  } await page.waitForTimeout(100); }
 throw new Error(`Expected one visible Settings button, got ${await button.count()}`);
}
// Connected with the server list collapsed there is no navigation row above the channel list:
// Settings is the toolbar's Configure button there, Home is in the server list.
async function settingsReachable(page: Page) {
 const navigation = page.getByRole('group', { name: 'App navigation', exact: true });
 for (let n = 0; n < 50; n++) {
  if (await navigation.count() && await navigation.first().isVisible()) return oneSettings(page);
  const configure = page.getByRole('button', { name: 'Configure', exact: true });
  if (await configure.count() === 1 && await configure.isVisible()) return;
  await page.waitForTimeout(100);
 }
 throw new Error('Neither the navigation nor the Configure button is there');
}
async function openSettings(page: Page) {
 const settings = page.getByRole('button', { name: 'Settings', exact: true });
 if (await settings.count() && await settings.first().isVisible()) await settings.first().click();
 else await page.getByRole('button', { name: 'Configure', exact: true }).click();
}
try {
 await context.addInitScript(() => {
  localStorage.setItem('mumh5.settings', JSON.stringify({ interface: 'rooms', arrangement: 'classic', railHidden: false, toolbar: { items: ['settings', 'settings', 'mic'], hidden: [] } }));
  // Wide browser windows open Settings as a pop-up; this smoke checks the in-page dialog
  localStorage.setItem('mumh5.settingsInline', '1');
  const Original = window.WebSocket;
  window.WebSocket = class extends Original {
   constructor(url: string | URL, protocols?: string | string[]) { super(url, protocols); (window as unknown as { testSocket: WebSocket }).testSocket = this; }
  };
 });
 const page = await context.newPage(); page.on('pageerror', e => errors.push(e.stack ?? e.message));
 await page.route('https://**/*', route => route.abort());
 await page.goto(base);
 await page.getByRole('button', { name: /Create a new identity/ }).click();
 await page.getByLabel('Name', { exact: true }).fill('debug-smoke');
 await page.getByRole('button', { name: 'Create', exact: true }).click();
 await page.getByRole('button', { name: 'Skip for now' }).click();
 await page.getByRole('button', { name: 'Done', exact: true }).click();
 await page.locator('.app.classic').waitFor(); await oneSettings(page);
 console.log('PASS legacy Rooms setting falls back without changing Classic layout');
 for (const name of ['Modern', 'Classic', 'Stacked']) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  require(await page.getByRole('radiogroup', { name: 'Interface', exact: true }).count() === 0, 'Interface selector remains');
  const layouts = page.getByRole('radiogroup', { name: 'Layout', exact: true });
  require(await layouts.getByRole('radio').count() === 3, 'Existing layout options changed');
  await layouts.getByRole('radio', { name, exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await oneSettings(page); await page.setViewportSize({ width: 390, height: 844 }); await oneSettings(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Hide server list', exact: true }).click(); await oneSettings(page);
  await page.getByRole('button', { name: 'Show servers', exact: true }).click(); await oneSettings(page);
 }
 console.log('PASS Settings next to Home across layouts and sizes, with rail shown and hidden');
 await page.locator('section.home').getByRole('button', { name: 'Add a server', exact: true }).click();
 if (await page.locator('select#c-host').count()) await page.locator('select#c-host').selectOption('127.0.0.1:64750');
 else { await page.getByLabel('Address', { exact: true }).fill('127.0.0.1'); await page.getByLabel('Port', { exact: true }).fill('64750'); }
 await page.getByLabel('Username', { exact: true }).fill('debug-smoke');
 await page.getByLabel('Password', { exact: false }).fill('private-password-sentinel');
 await page.getByRole('button', { name: 'Save and connect' }).click(); await page.getByText('Root', { exact: true }).first().waitFor();
 await settingsReachable(page);
 // The toolbar keeps its own Configure button as well (once, although the saved layout lists it twice)
 const configure = page.getByRole('button', { name: 'Configure', exact: true });
 require(await configure.count() === 1, `Expected one Configure button in the toolbar, got ${await configure.count()}`);
 await configure.click(); await page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor();
 await page.getByRole('button', { name: 'Done', exact: true }).click(); await settingsReachable(page);
 console.log('PASS toolbar Configure button opens Settings');
 // Hotkeys: record a mute combination in the new section, then use it
 await openSettings(page);
 await page.getByRole('tab', { name: 'Hotkeys', exact: true }).click();
 require(await page.getByRole('checkbox', { name: /in the background/ }).count() === 0, 'System-wide option shown in the browser');
 await page.locator('#hk-mute').click();
 await page.keyboard.press('Control+Shift+KeyM');
 require((await page.locator('#hk-mute').innerText()).includes('Ctrl + Shift + M'), `Recorded hotkey: ${await page.locator('#hk-mute').innerText()}`);
 await page.getByRole('button', { name: 'Done', exact: true }).click(); await settingsReachable(page);
 const micButton = () => page.locator('button[aria-label="Mute"], button[aria-label="Unmute"]').first();
 const before = await micButton().getAttribute('aria-label');
 await page.keyboard.press('Control+Shift+KeyM');
 await page.waitForFunction(b => document.querySelector('button[aria-label="Mute"], button[aria-label="Unmute"]')?.getAttribute('aria-label') !== b, before);
 await page.keyboard.press('Control+Shift+KeyM');
 await page.waitForFunction(b => document.querySelector('button[aria-label="Mute"], button[aria-label="Unmute"]')?.getAttribute('aria-label') === b, before);
 // A plain key typed into the chat stays text: give mute a single key and type it
 await openSettings(page); await page.getByRole('tab', { name: 'Hotkeys', exact: true }).click();
 await page.locator('#hk-mute').click(); await page.keyboard.press('KeyQ');
 await page.getByRole('button', { name: 'Done', exact: true }).click(); await settingsReachable(page);
 const composer = page.locator('[contenteditable=true]').first();
 if (await composer.isVisible()) { await composer.click(); await page.keyboard.press('KeyQ'); require(await micButton().getAttribute('aria-label') === before, 'A single-key hotkey fired while typing'); await composer.fill(''); }
 await openSettings(page); await page.getByRole('tab', { name: 'Hotkeys', exact: true }).click();
 await page.getByRole('button', { name: 'Clear' }).first().click();
 await page.getByRole('button', { name: 'Done', exact: true }).click(); await settingsReachable(page);
 console.log('PASS hotkeys: recorded in Settings, toggle mute, stay out of typing');
 for (const name of ['Modern', 'Classic', 'Stacked']) {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radio', { name, exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click(); await settingsReachable(page);
  if (await page.getByRole('button', { name: 'Hide server list', exact: true }).count()) await page.getByRole('button', { name: 'Hide server list', exact: true }).click();
  // Collapsed: no navigation row above the channel list, one Configure button
  require(!await page.getByRole('group', { name: 'App navigation', exact: true }).isVisible().catch(() => false), `${name}: navigation buttons above the channel list`);
  await settingsReachable(page);
  // Home through the server list
  await page.getByRole('button', { name: 'Show servers', exact: true }).click();
  await page.getByRole('button', { name: 'Go to home screen', exact: true }).click(); await settingsReachable(page);
  await page.getByRole('button', { name: 'Back to server', exact: true }).click(); await settingsReachable(page);
  await page.setViewportSize({ width: 390, height: 844 }); await settingsReachable(page);
  await page.setViewportSize({ width: 1280, height: 800 }); await settingsReachable(page);
 }
 await page.screenshot({ path: `${new URL('../../', import.meta.url).pathname}.tooling/navigation-settings.png` });
 console.log('PASS connected Home/Settings placement with rail hidden, home overlay, and phone layouts');
 async function openLog() {
  await openSettings(page);
  await page.getByRole('tab', { name: 'About', exact: true }).click();
  await page.getByRole('button', { name: 'Open debug log', exact: true }).click();
  return page.getByRole('dialog', { name: 'Debug log', exact: true });
 }
 let log = await openLog(); await log.getByText('Background timer worker ready', { exact: false }).waitFor();
 await log.getByText('Server synchronized', { exact: false }).waitFor();
 await log.getByRole('button', { name: 'Copy log' }).click();
 const copied = await page.evaluate(() => navigator.clipboard.readText());
 require(copied.includes('Server synchronized') && !copied.includes('private-password-sentinel'), 'Copy log missing diagnostics or includes credentials');
 const downloading = page.waitForEvent('download'); await log.getByRole('button', { name: 'Download log' }).click();
 require((await downloading).suggestedFilename().startsWith('mumh5-debug-'), 'Debug download missing');
 await log.getByRole('searchbox').fill('nonexistent-filter-value'); await log.getByText('No matching events.').waitFor();
 await log.getByRole('searchbox').fill('');
 await page.screenshot({ path: `${new URL('../../', import.meta.url).pathname}.tooling/debug-log.png` });
 await page.keyboard.press('Escape'); await log.waitFor({ state: 'detached' });
 require(await page.getByRole('dialog', { name: 'Settings', exact: true }).count() === 1, 'Escape also closed Settings');
 await page.getByRole('button', { name: 'Done', exact: true }).click();
 console.log('PASS live debug window, copy, download, filtering, and nested Escape');
 // The previous missing worker meant no keepalives; stock Mumble times out after 30s.
 const background = await context.newPage(); await background.goto('about:blank'); await background.bringToFront();
 await page.waitForTimeout(36000); await page.bringToFront();
 await page.locator('.app:not(.home)').waitFor(); log = await openLog();
 const contents = await log.innerText(); require(contents.includes('Keepalive tick'), 'No keepalive diagnostics');
 require(!contents.includes('Connection closed'), 'Connection dropped during idle keepalive test');
 console.log('PASS idle/background connection survives stock Mumble timeout');
 await log.getByRole('button', { name: 'Done', exact: true }).click();
 await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
 await page.getByRole('radio', { name: 'Modern', exact: true }).click(); await page.getByRole('button', { name: 'Done', exact: true }).click();
 await page.setViewportSize({ width: 390, height: 844 }); await oneSettings(page);
 await page.getByRole('button', { name: 'Open channels' }).click(); await oneSettings(page);
 const scrim = page.getByRole('button', { name: 'Close', exact: true });
 const scrimBox = await scrim.boundingBox(); require(scrimBox, 'Drawer backdrop missing');
 await scrim.click({ position: { x: scrimBox!.width - 8, y: scrimBox!.height / 2 } }); await oneSettings(page);
 console.log('PASS one Settings button in connected phone header and open drawer');
 await page.evaluate(() => (window as unknown as { testSocket: WebSocket }).testSocket.close(4001, 'Simulated gateway interruption'));
 log = await openLog(); await log.getByText('Simulated gateway interruption', { exact: false }).first().waitFor();
 require((await log.innerText()).includes('4001'), 'WebSocket close code missing');
 await log.getByRole('button', { name: 'Clear log' }).click(); await log.getByText('No matching events.').waitFor();
 console.log('PASS disconnect close code/reason captured and log can be cleared');
 require(errors.length === 0, errors.join('\n')); console.log('PASS settings/debug/keepalive integration');
} finally { await browser.close(); }
