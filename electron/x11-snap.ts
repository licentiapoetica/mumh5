import x11, { type XDisplay } from 'x11';
import { sharesWindowEdge, type WindowBounds } from './window-edges.ts';

const properties = [
  '_NET_CLIENT_LIST', '_NET_CURRENT_DESKTOP', '_NET_WM_DESKTOP', '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE',
  '_NET_FRAME_EXTENTS', '_GTK_FRAME_EXTENTS'
] as const;
const values = ['_NET_WM_STATE_HIDDEN', '_NET_WM_WINDOW_TYPE_NORMAL', '_NET_WM_WINDOW_TYPE_DIALOG'] as const;

// X11 windows can disappear between enumeration and a request. Treat BadWindow like a missing reply.
function query<T>(send: (callback: (error: Error | null, result: T) => void) => void) {
  return new Promise<T | undefined>(resolve => send((error, result) => resolve(error ? undefined : result)));
}

export async function watchX11Snap(trackedIds: () => readonly number[], changed: (ids: ReadonlySet<number>) => void) {
  const { client, screen } = await new Promise<XDisplay>((resolve, reject) => {
    x11.createClient({ disableBigRequests: true }, (error, display) => error ? reject(error) : resolve(display));
  });
  client.on('error', () => {}); // Window attributes may also change after an event subscription is queued.
  const root = screen[client.screenNum]?.root;
  if (!root) {
    client.terminate();
    throw new Error('No X11 root window');
  }

  const atoms = await Promise.all([...properties, ...values].map(async name =>
    [name, await query<number>(reply => client.InternAtom(0, name, reply)) ?? 0] as const));
  const atom = Object.fromEntries(atoms) as Record<(typeof atoms)[number][0], number>;
  const geometryMask = x11.eventMask.StructureNotify | x11.eventMask.PropertyChange;
  const trackedProperties = new Set(properties.map(name => atom[name]));
  const property = async (window: number, name: typeof properties[number], length = 64) => {
    const reply = await query<{ format: number; data: Buffer }>(done => client.GetProperty(0, window, atom[name], 0, 0, length, done));
    if (reply?.format !== 32) return undefined;
    return Array.from({ length: reply.data.length / 4 }, (_, i) => reply.data.readUInt32LE(i * 4));
  };

  async function bounds(window: number, desktop: number | undefined): Promise<WindowBounds | undefined> {
    const [attributes, desktops, states, types] = await Promise.all([
      query<{ mapState: number; overrideRedirect: number; klass: number }>(reply => client.GetWindowAttributes(window, reply)),
      property(window, '_NET_WM_DESKTOP'), property(window, '_NET_WM_STATE'), property(window, '_NET_WM_WINDOW_TYPE')
    ]);
    const current = desktops?.[0];
    if (attributes?.mapState !== 2 || attributes.overrideRedirect || attributes.klass !== 1 ||
      states?.includes(atom._NET_WM_STATE_HIDDEN) ||
      (desktop !== undefined && current !== undefined && current !== desktop && current !== 0xffffffff) ||
      (types?.length && !types.includes(atom._NET_WM_WINDOW_TYPE_NORMAL) && !types.includes(atom._NET_WM_WINDOW_TYPE_DIALOG))) return;

    const [geometry, position, frame, shadow] = await Promise.all([
      query<{ width: number; height: number; borderWidth: number }>(reply => client.GetGeometry(window, reply)),
      query<{ sameScreen: number; destX: number; destY: number }>(reply => client.TranslateCoordinates(window, root, 0, 0, reply)),
      property(window, '_NET_FRAME_EXTENTS'), property(window, '_GTK_FRAME_EXTENTS')
    ]);
    if (!geometry || !position?.sameScreen) return;
    // EWMH extents include the manager's decorations. GTK extents describe padding inside a client window.
    const extents = frame?.length === 4 && frame.some(Boolean) ? frame
      : shadow?.length === 4 ? shadow.map(value => -value) : Array<number>(4).fill(geometry.borderWidth);
    const [left, right, top, bottom] = extents;
    const width = geometry.width + left + right, height = geometry.height + top + bottom;
    if (width > 0 && height > 0) return { x: position.destX - left, y: position.destY - top, width, height };
  }

  let watched = new Set<number>();
  let last = new Set<number>();
  let pending = false;
  let updating = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function update() {
    const ids = trackedIds();
    if (!ids.length) return new Set<number>();
    const [clients, desktop] = await Promise.all([
      property(root, '_NET_CLIENT_LIST', 4096), property(root, '_NET_CURRENT_DESKTOP')
    ]);
    const windows = clients ?? (await query<{ children: number[] }>(reply => client.QueryTree(root, reply)))?.children ?? [];
    const next = new Set(windows);
    for (const id of next) if (!watched.has(id)) client.ChangeWindowAttributes(id, { eventMask: geometryMask });
    for (const id of watched) if (!next.has(id)) client.ChangeWindowAttributes(id, { eventMask: 0 });
    watched = next;

    const positions = new Map<number, WindowBounds>();
    await Promise.all(windows.map(async id => {
      const rect = await bounds(id, desktop?.[0]);
      if (rect) positions.set(id, rect);
    }));
    return new Set(ids.filter(id => {
      const rect = positions.get(id);
      return rect && [...positions].some(([other, neighbour]) => id !== other && sharesWindowEdge(rect, neighbour));
    }));
  }

  function schedule() {
    pending = true;
    if (stopped || updating || timer) return;
    timer = setTimeout(async () => {
      timer = undefined;
      updating = true;
      pending = false;
      try {
        const next = await update();
        if (!stopped && (next.size !== last.size || [...next].some(id => !last.has(id)))) changed(last = next);
      } catch {
        if (!stopped && last.size) changed(last = new Set());
      } finally {
        updating = false;
        if (pending) schedule();
      }
    }, 25);
  }

  client.on('event', (event: { name: string; atom?: number }) => {
    if ((event.name === 'PropertyNotify' && event.atom !== undefined && trackedProperties.has(event.atom)) ||
      ['ConfigureNotify', 'MapNotify', 'UnmapNotify', 'DestroyNotify', 'ReparentNotify'].includes(event.name)) schedule();
  });
  client.on('end', () => {
    stopped = true;
    clearTimeout(timer);
    if (last.size) changed(new Set());
  });
  client.ChangeWindowAttributes(root, { eventMask: x11.eventMask.SubstructureNotify | x11.eventMask.PropertyChange });
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    client.terminate();
  };
}
