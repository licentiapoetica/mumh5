# Translating mumh5

Texts are looked up by key. `src/locales/en.ts` is the source of truth and the fallback for every language.

- In a component or `src/lib/` file: `import { t, tn } from '../lib/i18n.svelte.ts'` and write `t('composer.sendFile')`,
  `t('home.editServer', { name })`, `tn('home.retrying', seconds)`. Keys are checked by `npm run check`.
  Use the literal key, not a variable or a template, so the test can see it.
- Keys are `area.thing` in camelCase (`userBar.mute`, `settings.tab.voice`). Name the place the text is used, not
  the words, so a reworded text keeps its key. Two uses that need different words get two keys, even when the
  English is the same.
- Add the English text to `en.ts` first, then translations to the other catalogs. A text without a translation
  shows in English. Do not reuse a key for a different meaning; add a new one.
- Counts: write `'a.b'` (every count but the special ones) and `'a.b#one'` in the catalog, with `{n}` in the text.
  Other languages can add `#few`, `#many`, `#zero`, `#two` (Intl.PluralRules categories).
- `{placeholders}` must match English in plain entries. `npm test` checks this, rejects unknown or unused keys and
  prints each language's coverage.
- `src/core/` stays free of the settings store: return data or codes there and translate in the caller. Where core
  builds a sentence, it takes the words as an argument with English as the default (`describeDenial`,
  `describeLink`).
- A text with markup inside it keeps one key: put a placeholder where the element goes and split on it
  (`t('cert.changedText', { server: '\0' }).split('\0')`).
- Data with names (sound events, color schemes, permissions, corner groups, creator colors) has a lookup file in
  `src/lib/*-labels.ts` with one literal key per entry. A new built-in color scheme needs its two entries in
  `src/lib/theme-labels.ts`; the test checks this.
- Text that crosses to another client or is compared in code stays English and is translated where it is shown:
  `src/lib/error-text.ts` (connection, proxy, identity and update errors), `src/lib/status-text.ts` (file
  transfers and mumpeer) and `src/lib/share-reasons.ts`. A new message of that kind needs an entry there.
- The Electron main process and the Android shell have no catalog: the page sends them their words (tray menu,
  backup dialog, notification buttons).
- Add a language: create `src/locales/<code>.ts` like `de.ts`, add it to `LANGUAGES` in `src/core/i18n.ts`, to
  `catalogs` in `src/lib/i18n.svelte.ts` and to `test/i18n-catalogs.test.ts`.

## What stays English

- Text from elsewhere: messages a Mumble server or the operating system writes, certificate fields, country
  names in the public server list, emoji names (and so emoji search) and code language names.
- The connection log and the copied stream statistics, which go into bug reports.
- Text other people's clients receive: poke messages, file announcements.
- Chat lines such as "joined the channel" keep the language they were written in.
- Names saved once as data, such as the default name of an identity created by the desktop app.
- Electron's built-in application menu, the web app manifest's description, the Android app's notification channel
  name and its "no server address" page, and rarely seen internal errors (audio codec, storage).
- Dates and numbers follow the system's format.
