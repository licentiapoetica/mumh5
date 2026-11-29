import { t } from './i18n.svelte.ts';
// The built-in roles keep their English names in the published role data (src/core/roles.ts);
// an unchanged one is shown in the language in use.
const builtin: Record<string, [string, () => string]> = {
  admin: ['Admin', () => t('audience.admin')],
  auth: ['Registered', () => t('audience.auth')],
  all: ['Everyone', () => t('audience.all')]
};

export function shownRoleName(g: string, name: string): string {
  const b = builtin[g];
  return b && b[0] === name ? b[1]() : name;
}

const icons: Record<string, () => string> = {
  crown: () => t('icon.crown'), shield: () => t('icon.shield'), star: () => t('icon.star'),
  gem: () => t('icon.gem'), bolt: () => t('icon.bolt'), heart: () => t('icon.heart'),
  note: () => t('icon.note'), flag: () => t('icon.flag'), user: () => t('icon.user'), globe: () => t('icon.globe')
};

export const roleIconName = (id: string): string => icons[id]?.() ?? id;
