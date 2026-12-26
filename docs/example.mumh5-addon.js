/* mumh5-addon
{
  "api": 1,
  "id": "tone",
  "name": "Test tone",
  "version": "1.0.0",
  "description": "Plays links like https://tone.example/440?seconds=60&title=Concert+pitch",
  "hosts": [],
  "accepts": ["tone.example"],
  "address": "https://tone.example/?tone={key}"
}
*/
// An example of a player add-on for mumh5, see addons.md. A tone and a clock, so nothing is loaded.
const tell = message => parent.postMessage(message, '*');

const screen = document.createElement('div');
screen.style.cssText = 'height:100%;display:grid;place-items:center;color:#fff;font:600 10vh system-ui';
document.body.append(screen);

const sound = new AudioContext(), loudness = sound.createGain();
loudness.connect(sound.destination);
let tone = null, item = '', length = 0, from = 0, since = 0, playing = false;
const time = () => Math.min(length, playing ? from + (performance.now() - since) / 1000 : from);

function go(position, on) {
  from = position; since = performance.now(); playing = on;
  tone?.stop();
  tone = null;
  if (on) { tone = sound.createOscillator(); tone.frequency.value = pitch; tone.connect(loudness); tone.start(); void sound.resume(); }
  state();
}
let pitch = 440;
function state() {
  if (!item) return;
  if (playing && time() >= length) { tone?.stop(); tone = null; }
  screen.textContent = `${Math.floor(time())} s`;
  tell({ type: 'state', item, state: !playing ? 'paused' : time() >= length ? 'ended' : 'playing', time: time(), duration: length });
}
setInterval(state, 250);

window.addEventListener('message', e => {
  if (e.source !== parent) return;
  const m = e.data;
  switch (m.type) {
    case 'hello': tell({ type: 'ready' }); break;
    // The key of a title is ours: here "<pitch>/<seconds>"
    case 'find': {
      const u = new URL(m.url), key = u.searchParams.get('tone') ?? `${u.pathname.slice(1)}/${u.searchParams.get('seconds') ?? 60}`;
      const [hertz, seconds] = key.split('/').map(Number);
      if (hertz > 0 && seconds >= 1) tell({ type: 'found', n: m.n, titles: [{ key: `${hertz}/${seconds}`, title: u.searchParams.get('title') || `${hertz} Hz`, duration: seconds }] });
      else tell({ type: 'found', n: m.n, titles: [], error: 'unsupported' });
      break;
    }
    case 'load': {
      const [hertz, seconds] = m.key.split('/').map(Number);
      item = m.item;
      if (!(hertz > 0 && seconds >= 1)) { tell({ type: 'failed', item }); break; }
      pitch = hertz; length = seconds;
      go(m.position, m.playing);
      break;
    }
    case 'play': go(time(), true); break;
    case 'pause': go(time(), false); break;
    case 'seek': go(m.position, playing); break;
    case 'volume': loudness.gain.value = m.value * 0.2; break;
  }
});
