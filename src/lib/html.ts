import DOMPurify, { type Config } from 'dompurify';
import { escapeText, escapeHtml } from '../core/html.ts';
import { takeFiles, type FileMeta } from '../core/file-transfer.ts';
import { highlightCode, languageName, splitFences, codeBlockHtml } from '../core/code.ts';
import { ICON_PATHS } from './icons.ts';
import { t } from './i18n.svelte.ts';

export type EmbedKind = 'image' | 'video' | 'audio' | 'youtube' | 'link' | 'file';
// A file sent through the server: its details and the preview picture that came with it
export interface Embed { kind: EmbedKind; url: string; name: string; videoId?: string; start?: number; file?: FileMeta; poster?: string }

// YouTube links: watch, youtu.be, shorts, embed, live, music, mobile
export function youtubeVideo(href: string): { id: string; start: number } | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
    else id = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(u.pathname)?.[1] ?? '';
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  // t=90, t=1m30s, start=90
  const t = u.searchParams.get('t') ?? u.searchParams.get('start') ?? '';
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t);
  const start = m ? (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) : 0;
  return { id, start };
}

const EXT: Record<string, EmbedKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', bmp: 'image',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', ogv: 'video',
  mp3: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', wav: 'audio', flac: 'audio', m4a: 'audio', aac: 'audio'
};

export function mediaKind(name: string): EmbedKind | null {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? EXT[m[1].toLowerCase()] ?? null : null;
}

const purifyConfig: Config & { RETURN_DOM_FRAGMENT: true } = {
  ALLOWED_TAGS: ['a', 'b', 'i', 'u', 's', 'strong', 'em', 'br', 'p', 'span', 'div', 'ul', 'ol', 'li',
    'blockquote', 'code', 'pre', 'img', 'h1', 'h2', 'h3', 'h4', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'hr', 'sub', 'sup', 'font'],
  // style is reduced to a safe subset below; color is the <font color> attribute older clients send
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'style', 'color'],
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true
};

// Text styling that Mumble clients (Qt rich text) use; anything else is dropped
const STYLE_PROPS: Record<string, RegExp> = {
  'color': /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i,
  'background-color': /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i,
  'font-weight': /^(normal|bold|bolder|lighter|[1-9]00)$/i,
  'font-style': /^(normal|italic|oblique)$/i,
  'text-decoration': /^(none|underline|line-through|overline)( (underline|line-through|overline))*$/i,
  'font-size': /^(\d{1,2}(\.\d+)?(pt|px|em|%)|small|medium|large|x-large|xx-large|smaller|larger)$/i,
  'text-align': /^(left|right|center|justify)$/i
};

// rgb(1, 2, 3) -> #010203, which every Mumble client understands
function normalizeColor(v: string): string {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(v);
  return m ? '#' + m.slice(1, 4).map(n => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('') : v;
}

export function cleanStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    let value = decl.slice(i + 1).trim().replace(/\s*!important$/i, '');
    if (!STYLE_PROPS[prop]?.test(value)) continue;
    if (prop.endsWith('color')) value = normalizeColor(value);
    out.push(`${prop}:${value}`);
  }
  return out.join(';');
}

DOMPurify.addHook('afterSanitizeAttributes', node => {
  const el = node as Element;
  if (el.hasAttribute('style')) {
    const clean = cleanStyle(el.getAttribute('style') ?? '');
    if (clean) el.setAttribute('style', clean);
    else el.removeAttribute('style');
  }
  if (el.hasAttribute('color') && !STYLE_PROPS.color.test(el.getAttribute('color') ?? '')) el.removeAttribute('color');
  if (el.tagName === 'A') {
    const href = el.getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(href)) el.removeAttribute('href');
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  }
  // Only inline data: images; remote images would leak our IP to arbitrary hosts
  if (el.tagName === 'IMG' && !/^data:image\/(png|jpe?g|gif|webp);/i.test(el.getAttribute('src') ?? '')) {
    el.replaceWith(document.createTextNode('[image]'));
  }
});

// DOMPurify 3.5 types the result as nullable (no DOM); treat that as an empty message.
function sanitizeToFragment(html: string): DocumentFragment {
  return DOMPurify.sanitize(html, purifyConfig) ?? document.createDocumentFragment();
}

// Sanitize an incoming Mumble HTML message and pull out announced files and media links.
// Direct links to pictures, videos and sounds become media embeds whatever the host; the message
// view loads those from trusted hosts at once and asks first for the rest (MediaLink.svelte).
export function renderIncoming(raw: string, trustedHosts: string[], inlineImages = false): { html: string; embeds: Embed[] } {
  const { html, files } = takeFiles(raw);
  const frag = sanitizeToFragment(html);
  const embeds: Embed[] = files.map(f => ({ kind: 'file', url: `file:${f.meta.i}`, name: f.meta.n, file: f.meta, poster: f.poster }));
  let trustedMedia = false;
  for (const a of frag.querySelectorAll('a[href]')) {
    const yt = youtubeVideo(a.getAttribute('href')!);
    if (yt) {
      if (!embeds.some(e => e.videoId === yt.id) && embeds.filter(e => e.kind === 'youtube').length < 3) {
        embeds.push({ kind: 'youtube', url: a.getAttribute('href')!, name: a.textContent ?? '', videoId: yt.id, start: yt.start });
      }
      continue;
    }
    let url: URL;
    try { url = new URL(a.getAttribute('href')!); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || embeds.some(e => e.url === url.href)) continue;
    let name = url.pathname.split('/').pop() ?? '';
    try { name = decodeURIComponent(name); } catch { /* keep it encoded */ }
    const kind = mediaKind(name);
    if (kind) {
      if (embeds.filter(e => e.kind === kind).length < 4) embeds.push({ kind, url: url.href, name });
      trustedMedia ||= trustedHosts.includes(url.host.toLowerCase());
    }
    // Other web links get a preview card
    else if (embeds.filter(e => e.kind === 'link').length < 2) embeds.push({ kind: 'link', url: url.href, name: a.textContent ?? '' });
  }
  codeBlocks(frag);
  // Pictures uploaded to a host come with an inline thumbnail for vanilla clients; we show the real media instead
  if (trustedMedia) frag.querySelectorAll('img').forEach(img => img.remove());
  // Chat pictures use the same filename, preview and download card as shared files.
  // Descriptions keep their inline markup because their views render HTML only.
  if (inlineImages) for (const img of frag.querySelectorAll('img')) {
    const url = img.getAttribute('src') ?? '';
    if (!/^data:image\/(png|jpe?g|gif|webp);/i.test(url)) continue;
    const extension = /^data:image\/([^;]+)/i.exec(url)![1].replace('jpeg', 'jpg');
    if (!embeds.some(e => e.url === url)) embeds.push({ kind: 'image', url, name: img.getAttribute('alt') || `${t('media.picture')}.${extension}` });
    img.remove();
  }
  const div = document.createElement('div');
  div.append(frag);
  return { html: div.innerHTML.replace(/^(<br\s*\/?>)+|(<br\s*\/?>)+$/g, ''), embeds };
}

const svg = (name: string, cls: string) =>
  `<svg class="${cls}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="${ICON_PATHS[name]}"/></svg>`;

// Every <pre> becomes a highlighted block with its language over it (CSS, from data-lang) and a
// copy button (App.svelte). Runs after sanitizing: these classes and the button cannot come from
// a message. Nothing here adds text, so previews and "Copy message text" see only the code.
function codeBlocks(frag: DocumentFragment): void {
  for (const pre of frag.querySelectorAll('pre')) {
    if (!frag.contains(pre)) continue;
    // Qt and the desktop client's Markdown break lines with <br>
    pre.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    const { html, lang } = highlightCode(pre.textContent ?? '', pre.getAttribute('title'));
    const box = document.createElement('div');
    box.className = 'code';
    box.dataset.lang = !lang ? t('creator.group.text') : lang === 'plaintext' ? t('code.plain') : languageName(lang);
    box.innerHTML = `<button type="button" class="copy">${svg('copy', 'idle')}${svg('check', 'done')}</button>`;
  const copy = box.firstElementChild!;
  copy.setAttribute('title', t('code.copy'));
  copy.setAttribute('aria-label', t('code.copy'));
    const out = document.createElement('pre');
    out.className = 'hl';
    out.innerHTML = html;
    box.append(out);
    pre.replaceWith(box);
  }
}

// Plain composer text to the HTML Mumble clients expect: escaped, links clickable, newlines as <br/>,
// ```fenced``` code as <pre> and `inline code` as <code>, like the desktop client's Markdown.
// Output must stay well-formed XML: Murmur parses long messages as XML and denies them otherwise.
export function textToHtml(text: string): string {
  return splitFences(text).map(p => 'code' in p ? codeBlockHtml(p.code, p.lang) : inlineToHtml(p.text)).join('');
}

function inlineToHtml(text: string): string {
  return text.split(/`([^`\n]+)`/).map((s, i) => i % 2 ? `<code>${escapeHtml(s)}</code>` : escapeHtml(s)
    .replace(/https?:\/\/[^\s<]+[^\s<.,:;"')\]]/g, url => `<a href="${url}">${url}</a>`)
    .replace(/\r?\n/g, '<br/>')).join('');
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

// ─── Outgoing rich text (comments) ────────────────────────────────────────────

const VOID_TAGS = new Set(['br', 'hr', 'img']);
const OUT_ATTRS = new Set(['href', 'src', 'alt', 'title', 'style', 'color']);

function serialize(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? '');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  const attrs = [...el.attributes].filter(a => OUT_ATTRS.has(a.name)).map(a => ` ${a.name}="${escapeHtml(a.value)}"`).join('');
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs}/>`;
  return `<${tag}${attrs}>${[...el.childNodes].map(serialize).join('')}</${tag}>`;
}

// Turns plain URLs in text into links (not inside existing links)
function linkifyNodes(root: Node): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const t of texts) {
    if ((t.parentElement as Element | null)?.closest('a')) continue;
    const parts = (t.data).split(/(https?:\/\/[^\s<]+[^\s<.,:;"')\]])/);
    if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    parts.forEach((p, i) => {
      if (i % 2) {
        const a = document.createElement('a');
        a.setAttribute('href', p);
        a.textContent = p;
        frag.append(a);
      } else if (p) frag.append(p);
    });
    t.replaceWith(frag);
  }
}

// Sanitized, well-formed XHTML that Murmur's XML check accepts and Mumble clients render
export function toMumbleHtml(html: string, opts: { linkify?: boolean } = {}): string {
  const frag = sanitizeToFragment(html);
  if (opts.linkify) linkifyNodes(frag);
  return [...frag.childNodes].map(serialize).join('')
    .replace(/(<p><br\/><\/p>)+$/, '')
    .replace(/^(<br\/>)+|(<br\/>)+$/g, '')
    .trim();
}

