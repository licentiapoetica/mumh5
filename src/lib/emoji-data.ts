import { SKIN_TONES, toGroups, type EmojiGroup, type RawEmojiGroup } from '../core/emoji.ts';

// A separate chunk, so the palette costs nothing until someone opens the picker or types a shortcode
let loading: Promise<EmojiGroup[]> | null = null;
export function loadEmoji(): Promise<EmojiGroup[]> {
  loading ??= import('unicode-emoji-json/data-by-group.json').then(m => toGroups(m.default as RawEmojiGroup[]));
  loading.catch(() => { loading = null; });
  return loading;
}

// The skin tone picked last in the picker, an index into SKIN_TONES
export function savedTone(): number {
  try {
    const n = Number(localStorage.getItem('mumh5.emojiTone'));
    return Number.isInteger(n) && n >= 0 && n < SKIN_TONES.length ? n : 0;
  } catch { return 0; }
}

export function saveTone(index: number) {
  try { localStorage.setItem('mumh5.emojiTone', String(index)); } catch { /* storage unavailable */ }
}
