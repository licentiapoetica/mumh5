// The app asks for the address of a mumh5 site on its first start (SiteActivity). For a build of your
// own that already knows it, set MUMH5_APP_URL to its https address before `npx cap sync`.
const url = process.env.MUMH5_APP_URL;

/** @type {import('@capacitor/cli').CapacitorConfig} */
const config = {
  appId: 'org.mumh5.app',
  appName: 'mumh5',
  webDir: 'www',
  // This folder is both the Capacitor project and its Android project
  android: { path: '.' },
  server: url ? { url, androidScheme: 'https' } : undefined,
};

module.exports = config;
