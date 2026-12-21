import { parse, type ChildNode } from 'postcss';

export type PluginThemeId = `plugin:${string}:${string}`;
export type DesktopFrame = 'system' | 'custom' | 'transparent';

export interface ThemeLabels {
  name: string;
  note: string;
}

export interface ThemePluginVariant extends ThemeLabels {
  id: PluginThemeId;
  light: boolean;
  desktopFrame: DesktopFrame;
  labels: Record<string, ThemeLabels>;
}

export interface ThemePlugin {
  id: string;
  name: string;
  variants: ThemePluginVariant[];
  source: string;
  css: string;
}

export const THEME_PLUGIN_SUFFIX = '.mumh5-theme.css';
export const THEME_PLUGIN_MAX = 128 * 1024;
const slug = /^[a-z][a-z0-9-]{0,39}$/;
const functions = new Set([
  'is', 'where', 'not', 'has', 'nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type',
  'var', 'calc', 'min', 'max', 'clamp', 'rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'oklab', 'color', 'color-mix', 'light-dark',
  'linear-gradient', 'radial-gradient', 'conic-gradient', 'repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient',
  'translate', 'translatex', 'translatey', 'rotate', 'scale', 'scalex', 'scaley', 'skew',
  'blur', 'brightness', 'contrast', 'grayscale', 'hue-rotate', 'invert', 'opacity', 'saturate', 'sepia', 'drop-shadow',
  'inset', 'circle', 'ellipse', 'polygon', 'cubic-bezier', 'steps', 'repeat', 'minmax', 'fit-content'
]);
const atRules = new Set(['media', 'supports', 'keyframes', 'property']);

export const isPluginTheme = (id: unknown): id is PluginThemeId =>
  typeof id === 'string' && /^plugin:[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9-]{0,39}$/.test(id);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const label = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function labels(raw: unknown): ThemeLabels | null {
  return object(raw) && label(raw.name, 80) && typeof raw.note === 'string' && raw.note.length <= 240
    ? { name: raw.name.trim(), note: raw.note.trim() } : null;
}

function variantsOf(pluginId: string, value: unknown, desktopFrame: DesktopFrame): ThemePluginVariant[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 12) return null;
  const variants: ThemePluginVariant[] = [];
  for (const raw of value) {
    if (!object(raw) || typeof raw.id !== 'string' || !slug.test(raw.id) || typeof raw.light !== 'boolean') return null;
    const text = labels(raw);
    if (!text || (raw.labels !== undefined && !object(raw.labels))) return null;
    const id: PluginThemeId = `plugin:${pluginId}:${raw.id}`;
    if (variants.some(v => v.id === id)) return null;
    const translations: [string, ThemeLabels][] = [];
    for (const [language, value] of Object.entries(raw.labels ?? {})) {
      const text = labels(value);
      if (!/^[a-z]{2}$/.test(language) || !text) return null;
      translations.push([language, text]);
    }
    variants.push({ ...text, id, light: raw.light, desktopFrame, labels: Object.fromEntries(translations) });
  }
  return variants;
}

function scopedCss(nodes: ChildNode[], scope: string, namespace: string): string {
  return nodes.map(rule => {
    if (rule.type === 'comment') return '';
    // Keep overlapping shorthands and longhands in source order. The browser's CSSOM
    // serializer can lose a shorthand with var() when one of its longhands is overridden.
    if (rule.type === 'rule' && rule.nodes.every(node => node.type === 'decl' || node.type === 'comment')) {
      return `@scope (${scope}) { ${rule.toString()} }`;
    }
    if (rule.type === 'atrule' && rule.nodes) {
      const at = rule.name.toLowerCase();
      if (at === 'media' || at === 'supports') return `@${at} ${rule.params} { ${scopedCss(rule.nodes, scope, namespace)} }`;
      const text = rule.toString();
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      const parsed = sheet.cssRules[0];
      if (parsed instanceof CSSKeyframesRule && parsed.name.startsWith(`${namespace}_`)) return text;
      if (typeof CSSPropertyRule !== 'undefined' && parsed instanceof CSSPropertyRule && parsed.name.startsWith(`--${namespace}_`)) return text;
    }
    throw new Error('Unsupported theme plugin rule');
  }).join('\n');
}

// PostCSS reads a string on past a line break, the browser ends it there, so the two would
// disagree on where a rule ends. Without backslashes and comments every quote opens or closes one.
function multilineString(css: string): boolean {
  let quote = '';
  for (const char of css) {
    if (quote) {
      if (char === quote) quote = '';
      else if (char === '\n' || char === '\r' || char === '\f') return true;
    } else if (char === '"' || char === "'") quote = char;
  }
  return quote !== '';
}

// The browser's own reading of the compiled sheet: one rule per source rule, and every style
// rule inside an @scope, so nothing can reach other themes.
function contained(compiled: string, expected: number): boolean {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(compiled);
  const inside = (rules: CSSRuleList): boolean => Array.from(rules).every(rule =>
    rule instanceof CSSScopeRule || rule instanceof CSSKeyframesRule
    || (typeof CSSPropertyRule !== 'undefined' && rule instanceof CSSPropertyRule)
    || ((rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) && inside(rule.cssRules)));
  return sheet.cssRules.length === expected && inside(sheet.cssRules);
}

/** Reads a version 1 package and compiles its CSS for the app and each variant's preview. */
export function parseThemePlugin(source: string): ThemePlugin | null {
  if (new TextEncoder().encode(source).length > THEME_PLUGIN_MAX) return null;
  const header = /^\s*\/\* mumh5-theme-plugin\s+([\s\S]*?)\*\//.exec(source);
  if (!header) return null;
  try {
    const meta: unknown = JSON.parse(header[1]);
    if (!object(meta) || meta.version !== 1 || typeof meta.id !== 'string' || !slug.test(meta.id) || !label(meta.name, 80)) return null;
    if (meta.desktopFrame !== undefined && meta.desktopFrame !== 'custom') return null;
    if (meta.transparentBackground !== undefined && typeof meta.transparentBackground !== 'boolean') return null;
    if (meta.transparentBackground && meta.desktopFrame !== 'custom') return null;
    const desktopFrame = meta.transparentBackground ? 'transparent' : meta.desktopFrame ?? 'system';
    const variants = variantsOf(meta.id, meta.variants, desktopFrame);
    if (!variants) return null;

    // Check names before handing the sheet to the browser. The allowlist keeps CSS resource
    // loading out of this format, including inside custom properties and nested rules.
    const css = source.slice(header[0].length).replace(/\/\*[\s\S]*?\*\//g, '');
    if (css.includes('\\') || css.includes('/*') || multilineString(css)
      || Array.from(css.matchAll(/([a-z_-][\w-]*)\(/gi), m => m[1].toLowerCase()).some(name => !functions.has(name))
      || Array.from(css.matchAll(/@([\w-]+)/g), m => m[1].toLowerCase()).some(name => !atRules.has(name))) return null;

    const scope = variants.flatMap(({ id }) => [`:root[data-theme="${id}"]`, `[data-theme-preview="${id}"]`]).join(', ');
    const nodes = parse(css).nodes;
    const compiled = scopedCss(nodes, scope, meta.id);
    return compiled.includes('@scope (') && contained(compiled, nodes.filter(node => node.type !== 'comment').length)
      ? { id: meta.id, name: meta.name.trim(), variants, source, css: compiled } : null;
  } catch {
    return null;
  }
}
