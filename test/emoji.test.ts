import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SKIN_TONES, SHORTCODE_ALIASES, closedShortcode, findShortcode, matchShortcodes, openShortcode, searchEmoji, toGroups, withTone, type RawEmojiGroup } from '../src/core/emoji.ts';

// Built at run time: the project's TypeScript target does not allow the v flag in a literal
const RGI = new RegExp('^\\p{RGI_Emoji}$', 'v');
const raw: RawEmojiGroup[] = JSON.parse(readFileSync(new URL('../node_modules/unicode-emoji-json/data-by-group.json', import.meta.url), 'utf8'));
const groups = toGroups(raw);
const all = groups.flatMap(g => g.emojis);

test('the palette holds every group and only valid emoji', () => {
  assert.equal(groups.length, 9);
  assert.ok(all.length > 1900);
  for (const e of all) assert.match(e.emoji, RGI, e.name);
});

test('every skin tone gives a valid emoji', () => {
  for (const { modifier } of SKIN_TONES) {
    for (const e of all.filter(x => x.tones)) assert.match(withTone(e.emoji, modifier), RGI, `${e.name} ${modifier}`);
  }
});

test('two people holding hands both get the tone, the handshake none', () => {
  const people = '\u{1F9D1}\u200D\u{1F91D}\u200D\u{1F9D1}';
  assert.equal(withTone(people, '\u{1F3FD}'), '\u{1F9D1}\u{1F3FD}\u200D\u{1F91D}\u200D\u{1F9D1}\u{1F3FD}');
});

test('search needs every word and ignores case', () => {
  assert.ok(searchEmoji(groups, 'THUMBS up').some(e => e.emoji === '\u{1F44D}'));
  assert.ok(!searchEmoji(groups, 'thumbs up').some(e => e.emoji === '\u{1F44E}'));
  assert.deepEqual(searchEmoji(groups, '   '), []);
});

test('every alias names an emoji, and an emoji carries its own name as a code', () => {
  for (const [alias, slug] of Object.entries(SHORTCODE_ALIASES)) {
    assert.ok(all.some(e => e.codes[e.codes.length - 1] === slug), `${alias} -> ${slug}`);
  }
  assert.equal(findShortcode(groups, 'thumbs_up')?.emoji, '\u{1F44D}');
  assert.equal(findShortcode(groups, '+1')?.emoji, '\u{1F44D}');
  assert.equal(findShortcode(groups, 'fire')?.emoji, '\u{1F525}');
  assert.equal(findShortcode(groups, 'not_an_emoji'), undefined);
});

test('a shortcode opens with a colon after a space, never inside a word, a time or a link', () => {
  assert.equal(openShortcode(':thu'), 'thu');
  assert.equal(openShortcode('hello :Fire'), 'fire');
  assert.equal(openShortcode('(:+1'), '+1');
  assert.equal(openShortcode('hi :t'), null, 'two characters at least');
  assert.equal(openShortcode('hi :t', 1), 't');
  assert.equal(openShortcode('at 12:30'), null);
  assert.equal(openShortcode('note:fire'), null);
  assert.equal(openShortcode('https://exa'), null);
  assert.equal(openShortcode(':fire '), null);
  assert.equal(closedShortcode('nice :fire:'), 'fire');
  assert.equal(closedShortcode(':x:'), 'x');
  assert.equal(closedShortcode('12:30:'), null);
  assert.equal(closedShortcode('a::'), null);
});

test('matches rank the exact code, then prefixes, then word starts', () => {
  const codes = (q: string) => matchShortcodes(groups, q).map(m => m.code);
  assert.equal(codes('fire')[0], 'fire');
  assert.equal(codes('smile')[0], 'smile');
  assert.equal(codes('thumbs')[0], 'thumbsup', 'the shorter alias first');
  assert.ok(codes('up').indexOf('thumbs_up') > codes('up').indexOf('upside_down'), 'a prefix before a word start');
  assert.equal(matchShortcodes(groups, 'face', 5).length, 5);
  const one = matchShortcodes(groups, 'thumbs', 50).filter(m => m.emoji.emoji === '\u{1F44D}');
  assert.equal(one.length, 1, 'each emoji once');
  assert.deepEqual(matchShortcodes(groups, 'zzzzqq'), []);
});
