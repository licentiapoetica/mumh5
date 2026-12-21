import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Bus } from './dbus.ts';
import { sharesWindowEdge } from './window-edges.ts';

const daemon = {
  destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus'
};
const kwin = 'org.kde.KWin';
const scripting = { path: '/Scripting', interface: 'org.kde.kwin.Scripting' };
const receiver = { path: '/dev/f0ck/mumh5/WindowSnap', interface: 'dev.f0ck.mumh5.WindowSnap', member: 'Changed' };

// This fixed script runs in KWin. Wayland clients cannot read the positions of their own windows
// or their neighbours. Only the captions of this process's snapped windows come back to Electron.
const script = (busName: string, scriptName: string) => `
const owner = ${JSON.stringify(busName)};
const pid = ${process.pid};
const timer = new QTimer();
timer.singleShot = true;
const schedule = () => { if (!timer.active) timer.start(0); };

function visible(window) {
  return window.normalWindow && !window.minimized && !window.hidden && !window.hiddenByShowDesktop &&
    (window.onAllDesktops || window.desktops.includes(workspace.currentDesktop)) &&
    (!window.activities.length || window.activities.includes(workspace.currentActivity));
}

const sharesEdge = ${sharesWindowEdge.toString()};

let last = '[]';
function report() {
  const windows = workspace.windowList().filter(visible);
  const own = windows.filter(window => window.pid === pid);
  const titles = own.filter(window =>
    own.filter(other => other.captionNormal === window.captionNormal).length === 1 &&
    (window.tile || windows.some(other => other !== window && sharesEdge(window.frameGeometry, other.frameGeometry)))
  ).map(window => window.captionNormal).sort();
  const state = JSON.stringify(titles);
  if (state === last) return;
  last = state;
  callDBus(owner, ${JSON.stringify(receiver.path)}, ${JSON.stringify(receiver.interface)}, ${JSON.stringify(receiver.member)}, state);
}

function watch(window) {
  if (!window.normalWindow) return;
  for (const signal of ['frameGeometryChanged', 'minimizedChanged', 'windowShown', 'windowHidden',
    'hiddenByShowDesktopChanged', 'desktopsChanged', 'activitiesChanged']) window[signal]?.connect(schedule);
  if (window.pid === pid) {
    window.tileChanged?.connect(schedule);
    window.captionChanged.connect(schedule);
  }
  schedule();
}

timer.timeout.connect(report);
workspace.windowList().forEach(watch);
workspace.windowAdded.connect(watch);
workspace.windowRemoved.connect(schedule);
workspace.currentDesktopChanged.connect(schedule);
workspace.currentActivityChanged.connect(schedule);
schedule();

// Clean up even if the app exits abruptly or the bus connection drops.
const lifetime = new QTimer();
lifetime.timeout.connect(() => {
  callDBus(${JSON.stringify(daemon.destination)}, ${JSON.stringify(daemon.path)}, ${JSON.stringify(daemon.interface)}, 'NameHasOwner', owner, alive => {
    if (!alive) callDBus(${JSON.stringify(kwin)}, ${JSON.stringify(scripting.path)}, ${JSON.stringify(scripting.interface)}, 'unloadScript', ${JSON.stringify(scriptName)});
  });
});
lifetime.start(5000);
`;

export async function watchKWinSnap(changed: (titles: ReadonlySet<string>) => void): Promise<() => void> {
  const bus = await Bus.session();
  const timeout = setTimeout(() => bus.close(), 5000);
  try {
    // Bind calls and notifications to the actual service owner. A theme never supplies script code.
    const [owner] = await bus.call({ ...daemon, member: 'GetNameOwner', signature: 's', body: [kwin] });
    if (typeof owner !== 'string') throw new Error('KWin is unavailable');
    const service = { ...scripting, destination: owner };
    const name = `mumh5-snap-${bus.name}`;
    const directory = await mkdtemp(path.join(tmpdir(), 'mumh5-snap-'));
    try {
      const file = path.join(directory, 'snap.js');
      await writeFile(file, script(bus.name, name), { mode: 0o600 });
      bus.onMethodCall(m => {
        if (m.sender !== owner || m.path !== receiver.path || m.interface !== receiver.interface ||
          m.member !== receiver.member || m.signature !== 's' || typeof m.body[0] !== 'string') return false;
        let titles: unknown;
        try { titles = JSON.parse(m.body[0]); }
        catch { return false; }
        if (!Array.isArray(titles) || !titles.every(title => typeof title === 'string')) return false;
        changed(new Set(titles));
        return true;
      });
      const [id] = await bus.call({ ...service, member: 'loadScript', signature: 'ss', body: [file, name] });
      if (typeof id !== 'number' || id < 0) throw new Error('KWin could not load window snapping');
      await bus.call({ destination: owner, path: `/Scripting/Script${id}`, interface: 'org.kde.kwin.Script', member: 'run' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    return () => bus.close();
  } catch (error) {
    bus.close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
