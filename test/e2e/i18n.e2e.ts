// The built app in German and back, without a Mumble server: setup, start screen and every Settings tab.
//   npm run build && npm run test:e2e:i18n
// Optional: SHOTS_DIR to save a screenshot of each German screen, to look for texts that do not fit.
import './english.ts';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const shots = process.env.SHOTS_DIR;
if (shots) mkdirSync(shots, { recursive: true });

// Nothing is read from or written to the real home folder
const scratch = mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-'));
const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
const app = await electron.launch({
  executablePath: electronPath as unknown as string,
  args: [root, `--user-data-dir=${path.join(scratch, 'profile')}`, '--ozone-platform=x11',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-audio-output'],
  env: {
    ...env as Record<string, string>,
    // The display's key stays where it is when HOME moves
    XAUTHORITY: env.XAUTHORITY ?? path.join(homedir(), '.Xauthority'),
    HOME: scratch,
    XDG_CONFIG_HOME: path.join(scratch, 'config'),
    XDG_CACHE_HOME: path.join(scratch, 'cache'),
    XDG_DATA_HOME: path.join(scratch, 'data')
  }
});

try {
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => localStorage.setItem('mumh5.settingsInline', '1'));
  const shot = async (name: string) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

  await page.getByRole('dialog', { name: 'Set up your identity' }).waitFor();
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('alice');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  // The server list starts hidden
  await page.getByRole('button', { name: 'Show servers' }).click();
  const rail = page.locator('.rail');
  const addTile = rail.locator('.tile.add').first();
  // A title is set aside while the pointer rests on its element, so the pointer moves off first
  const tileTitle = async () => {
    await page.mouse.move(700, 400);
    return addTile.getAttribute('title');
  };
  assert.equal(await tileTitle(), 'Add a server');
  console.log('ok: the app starts in English');

  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Accessibility' }).click();
  await page.locator('#s-lang').selectOption('de');
  const settings = page.getByRole('dialog', { name: 'Einstellungen' });
  await settings.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'de');
  assert.equal(await tileTitle(), 'Server hinzufügen', 'what is behind the dialog changes too');
  console.log('ok: German applies without a reload');

  const tabs = await settings.getByRole('tablist').first().getByRole('tab').all();
  assert.ok(tabs.length >= 8);
  for (const [i, tab] of tabs.entries()) {
    await tab.click();
    await shot(`settings-${i + 1}`);
  }
  await settings.getByRole('tab', { name: 'Darstellung' }).click();
  await settings.getByRole('radio', { name: 'Dunkel', exact: true }).waitFor();
  await settings.getByRole('button', { name: 'Fertig', exact: true }).click();
  await page.locator('section.home').getByRole('button', { name: 'Server hinzufügen' }).click();
  await page.getByRole('dialog', { name: 'Server hinzufügen' }).waitFor();
  await shot('add-server');
  await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await shot('start');
  console.log(`ok: ${tabs.length} settings tabs, the start screen and the server dialog in German`);

  // Kept across a reload
  await page.reload();
  await page.locator('section.home').getByRole('button', { name: 'Server hinzufügen' }).waitFor();
  await page.getByTitle('Einstellungen', { exact: true }).first().click();
  await page.getByRole('tab', { name: 'Barrierefreiheit' }).click();
  await page.locator('#s-lang').selectOption('auto');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await tileTitle(), 'Add a server');
  assert.deepEqual(errors, [], 'no errors in the page');
  console.log('ok: the choice survives a reload, and Automatic follows the system again');
} finally {
  await app.close();
  rmSync(scratch, { recursive: true, force: true });
  assert.equal(existsSync(path.join(homedir(), '.mozilla')), false, '~/.mozilla exists: check your Firefox profile');
}
