// Internet radio: the player for titles of a media server that every mumh5 has. It takes the
// messages of a player add-on (docs/addons.md) but runs in the app itself, since an add-on may only
// reach the hosts it names, and a station can be anywhere. The station sees our IP address, so
// nothing here starts before the person agreed.
import type { FromAddon, ToAddon } from '../core/addon.ts';

const STALL = 12000;
const RETRY = [1000, 3000, 6000];
const LATER = 30000; // after that it counts as not playing, but may come back

export class RadioPlayer {
  readonly ready = true;
  private readonly heard: (m: FromAddon) => void;
  private readonly timer = setInterval(() => this.tell(), 500);
  private audio: HTMLAudioElement | null = null;
  private item = '';
  private url = '';
  private wanted = false;
  private volume = 1;
  private device = '';
  private tries = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private last = { time: 0, at: 0 };

  constructor(heard: (m: FromAddon) => void) { this.heard = heard; }

  send(m: ToAddon): void {
    switch (m.type) {
      case 'load':
        this.shut();
        this.item = m.item;
        this.url = m.key;
        this.tries = 0;
        this.wanted = m.playing;
        if (m.playing) this.open();
        break;
      // Always from what is on air now, never from what was left in the buffer
      case 'play': this.wanted = true; this.open(); break;
      case 'pause': this.wanted = false; this.shut(); break;
      case 'volume': this.volume = m.value; if (this.audio) this.audio.volume = m.value; break;
    }
  }

  setDevice(id: string): void {
    this.device = id;
    const audio = this.audio as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    audio?.setSinkId?.(id).catch(() => { /* the system's device then */ });
  }

  private open(): void {
    this.shut();
    const audio = this.audio = new Audio();
    this.last = { time: 0, at: performance.now() };
    audio.volume = this.volume;
    this.setDevice(this.device);
    const broke = () => { if (this.audio === audio) this.broke(); };
    audio.onerror = audio.onended = broke;
    audio.src = this.url;
    audio.play().catch(broke);
  }

  private shut(): void {
    clearTimeout(this.retry);
    const audio = this.audio;
    this.audio = null;
    if (!audio) return;
    audio.pause();
    // Only this ends the connection to the station
    audio.removeAttribute('src');
    audio.load();
  }

  private broke(): void {
    this.shut();
    const wait = RETRY[this.tries++];
    if (wait == null) this.heard({ type: 'failed', item: this.item });
    this.retry = setTimeout(() => this.open(), wait ?? LATER);
  }

  private tell(): void {
    if (!this.item) return;
    const { audio } = this, now = performance.now(), time = audio?.currentTime ?? 0;
    const moving = time > this.last.time;
    if (moving) { this.last = { time, at: now }; this.tries = 0; }
    else if (audio && !audio.paused && now - this.last.at > STALL) return this.broke();
    // Paused by a media key, for example: the channel goes on, and so does this
    const state = !this.wanted || (audio?.paused && time > 0) ? 'paused' : moving ? 'playing' : 'loading';
    this.heard({ type: 'state', item: this.item, state, time, live: true, busy: false });
  }

  close(): void { clearInterval(this.timer); this.shut(); }
}
