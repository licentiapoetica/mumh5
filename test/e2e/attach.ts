import type { Locator } from 'playwright-core';

// Picks files in a composer and confirms the dialog that asks before anything is sent
export async function attach(input: Locator, files: Parameters<Locator['setInputFiles']>[0], caption = ''): Promise<void> {
  await input.setInputFiles(files);
  const dialog = input.page().getByRole('dialog', { name: /^Send to [#@]/ });
  await dialog.getByLabel('Caption').fill(caption);
  await dialog.getByLabel('Caption').press('Enter');
  await dialog.waitFor({ state: 'detached' });
}
