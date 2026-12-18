// The emoji palette: data comes from unicode-emoji-json, loaded only when the picker opens

export interface Emoji {
  emoji: string;
  name: string;
  tones: boolean;
  // Shortcodes for :name: in the message box, without colons
  codes: string[];
}

export interface EmojiGroup {
  name: string;
  slug: string;
  emojis: Emoji[];
}

export interface RawEmojiGroup {
  name: string;
  slug: string;
  emojis: { emoji: string; name: string; slug: string; skin_tone_support: boolean }[];
}

// The common chat names (as on GitHub, Slack and Discord) for emoji whose own name is longer
export const SHORTCODE_ALIASES: Record<string, string> = {
  grinning: 'grinning_face', smiley: 'grinning_face_with_big_eyes', smile: 'grinning_face_with_smiling_eyes',
  grin: 'beaming_face_with_smiling_eyes', laughing: 'grinning_squinting_face', sweat_smile: 'grinning_face_with_sweat',
  joy: 'face_with_tears_of_joy', rofl: 'rolling_on_the_floor_laughing', blush: 'smiling_face_with_smiling_eyes',
  wink: 'winking_face', heart_eyes: 'smiling_face_with_heart_eyes', kissing_heart: 'face_blowing_a_kiss',
  slight_smile: 'slightly_smiling_face', slight_frown: 'slightly_frowning_face', upside_down: 'upside_down_face',
  stuck_out_tongue: 'face_with_tongue', stuck_out_tongue_winking_eye: 'winking_face_with_tongue',
  thinking: 'thinking_face', roll_eyes: 'face_with_rolling_eyes', smirk: 'smirking_face', unamused: 'unamused_face',
  pensive: 'pensive_face', confused: 'confused_face', sleeping: 'sleeping_face', sunglasses: 'smiling_face_with_sunglasses',
  sob: 'loudly_crying_face', cry: 'crying_face', sweat: 'downcast_face_with_sweat', scream: 'face_screaming_in_fear',
  angry: 'angry_face', rage: 'enraged_face', poop: 'pile_of_poo', heart: 'red_heart',
  '+1': 'thumbs_up', thumbsup: 'thumbs_up', '-1': 'thumbs_down', thumbsdown: 'thumbs_down',
  wave: 'waving_hand', clap: 'clapping_hands', pray: 'folded_hands', muscle: 'flexed_biceps', raised_hands: 'raising_hands',
  v: 'victory_hand', shrug: 'person_shrugging', facepalm: 'person_facepalming', tada: 'party_popper', '100': 'hundred_points',
  white_check_mark: 'check_mark_button', heavy_check_mark: 'check_mark', x: 'cross_mark'
};

export const SKIN_TONES = [
  { name: 'Default', modifier: '' },
  { name: 'Light', modifier: '\u{1F3FB}' },
  { name: 'Medium-light', modifier: '\u{1F3FC}' },
  { name: 'Medium', modifier: '\u{1F3FD}' },
  { name: 'Medium-dark', modifier: '\u{1F3FE}' },
  { name: 'Dark', modifier: '\u{1F3FF}' }
];

export function toGroups(raw: RawEmojiGroup[]): EmojiGroup[] {
  const aliases = new Map<string, string[]>();
  for (const [alias, slug] of Object.entries(SHORTCODE_ALIASES)) aliases.set(slug, [...aliases.get(slug) ?? [], alias]);
  return raw.map(g => ({
    name: g.name,
    slug: g.slug,
    emojis: g.emojis.map(e => {
      const slug = e.slug.toLowerCase();
      return { emoji: e.emoji, name: e.name, tones: e.skin_tone_support, codes: [...aliases.get(slug) ?? [], slug] };
    })
  }));
}

// The modifier follows each person. The handshake joining two people takes none of its own
export function withTone(emoji: string, modifier: string): string {
  if (!modifier) return emoji;
  return emoji.replace(/(?!\u{1F91D}\u200D)(\p{Emoji_Modifier_Base})\uFE0F?/gu, `$1${modifier}`);
}

// Every word of the query must appear in the name
export function searchEmoji(groups: EmojiGroup[], query: string): Emoji[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return groups.flatMap(g => g.emojis.filter(e => {
    const name = e.name.toLowerCase();
    return words.every(w => name.includes(w));
  }));
}

// A colon at the start or after a space or an opening bracket, so "12:30" and "http://" never count
const CODE_START = String.raw`(?:^|[\s([{"'])`;
const OPEN_CODE = new RegExp(`${CODE_START}:([a-z0-9_+-]+)$`, 'i');
const CLOSED_CODE = new RegExp(`${CODE_START}:([a-z0-9_+-]+):$`, 'i');

// The shortcode being typed at the end of the text, without its colon
export function openShortcode(text: string, min = 2): string | null {
  const m = OPEN_CODE.exec(text);
  return m && m[1].length >= min ? m[1].toLowerCase() : null;
}

// A shortcode the text ends with, closed by its second colon
export function closedShortcode(text: string): string | null {
  return CLOSED_CODE.exec(text)?.[1].toLowerCase() ?? null;
}

export function findShortcode(groups: EmojiGroup[], code: string): Emoji | undefined {
  for (const g of groups) for (const e of g.emojis) if (e.codes.includes(code)) return e;
}

export interface ShortcodeMatch { emoji: Emoji; code: string }

// The exact code first, then codes that start with the query, then one of their words, then any
// containing it; shorter codes first within each. One entry per emoji, under its best code.
export function matchShortcodes(groups: EmojiGroup[], query: string, limit = 8): ShortcodeMatch[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const rank = (code: string) =>
    code === q ? 0 : code.startsWith(q) ? 1 : code.includes(`_${q}`) ? 2 : code.includes(q) ? 3 : -1;
  const found: (ShortcodeMatch & { rank: number })[] = [];
  for (const g of groups) {
    for (const emoji of g.emojis) {
      let best: { code: string; rank: number } | null = null;
      for (const code of emoji.codes) {
        const r = rank(code);
        if (r >= 0 && (!best || r < best.rank || (r === best.rank && code.length < best.code.length))) best = { code, rank: r };
      }
      if (best) found.push({ emoji, ...best });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.code.length - b.code.length);
  return found.slice(0, limit).map(({ emoji, code }) => ({ emoji, code }));
}
