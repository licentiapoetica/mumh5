import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// Deprecated since Svelte 5.62 but still working, and used all over the app. Every other warning
// stays on; remove a code here once its uses are migrated.
const notMigrated = new Set([
  'class_directive_deprecated',
  'const_tag_deprecated',
  'action_deprecated',
]);

export default {
  preprocess: vitePreprocess(),
  compilerOptions: { warningFilter: (warning) => !notMigrated.has(warning.code) },
};
