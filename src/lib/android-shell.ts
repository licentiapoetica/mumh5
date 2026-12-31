// The Android app (a Capacitor shell around this site) injects window.Capacitor. While voice runs it
// starts a foreground service, so the microphone and network keep working with the screen off.
// Everywhere else these calls do nothing. Plugins are called through nativePromise, since
// Capacitor.Plugins.Voice only exists after registerPlugin, which this page never calls.
import { connLog } from './conn-log.svelte.ts';

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  PluginHeaders?: { name: string; methods?: { name: string }[] }[];
  nativePromise?: (plugin: string, method: string, options: object) => Promise<unknown>;
  nativeCallback?: (plugin: string, method: string, options: object, callback: (data: unknown) => void) => unknown;
}

// True inside the Android app (Capacitor shell), false in any browser
export function inAndroidShell(): boolean {
  return !!(globalThis as { Capacitor?: CapacitorGlobal }).Capacitor?.isNativePlatform?.();
}

function call(method: string, options: object, plugin = 'Voice'): Promise<unknown> | null {
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  if (!cap.nativePromise) {
    connLog.add('android shell has no native bridge');
    return null;
  }
  return cap.nativePromise(plugin, method, options);
}

// The site can be newer than the installed app, so ask the bridge whether a method exists
function hasNative(plugin: string, method: string): boolean {
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.() || !cap.nativePromise) return false;
  return !!cap.PluginHeaders?.find(p => p.name === plugin)?.methods?.some(m => m.name === method);
}

// Called once the service runs, so a notification built with default buttons can be redrawn
let onStarted: (() => void) | null = null;
export function androidVoiceOnStarted(fn: () => void): void { onStarted = fn; }

export function androidVoiceStart(text = 'In voice'): void {
  call('start', { text })?.then(r => { onStarted?.(); connLog.add(`android voice service started, battery optimization ${(r as { batteryExempt?: boolean })?.batteryExempt ? 'off' : 'on'}`); },
    (e: unknown) => connLog.add(`android voice service failed: ${(e as Error)?.message ?? e}`));
}

export function androidVoiceStop(): void {
  call('stop', {})?.catch(() => {});
}

// The notification's buttons: "mute", "deafen" or "leave". Returns false outside the shell.
export function androidVoiceListen(fn: (action: string) => void): boolean {
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.() || !cap.nativeCallback) return false;
  cap.nativeCallback('Voice', 'addListener', { eventName: 'action' }, data => {
    const action = (data as { action?: unknown } | null)?.action;
    if (typeof action === 'string') fn(action);
  });
  return true;
}

// The app went to the background (or the screen off) or came back. The page cannot tell: while voice
// runs it always reads as visible. Older installed apps never report it.
export function androidOnBackground(fn: (background: boolean) => void): void {
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.() || !cap.nativeCallback) return;
  cap.nativeCallback('Voice', 'addListener', { eventName: 'background' }, data => {
    const background = (data as { background?: unknown } | null)?.background;
    if (typeof background === 'boolean') fn(background);
  });
}

// What the notification shows; ignored by the shell while voice is not running
export function androidVoiceUpdate(state: {
  text: string; muted: boolean; deafened: boolean;
  mute: string; unmute: string; deafen: string; undeafen: string; leave: string;
}): void {
  call('update', state)?.catch(() => {});
}

// The WebView ignores download links, so the app writes files to Downloads itself
export function androidCanSave(): boolean {
  return hasNative('Shell', 'saveBegin');
}

const SAVE_PIECE = 512 * 1024;

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Resolves with the name the file got in Downloads. toast: shown when done, {file} is that name.
export async function androidSave(blob: Blob, name: string, toast?: string): Promise<string> {
  const { id } = await call('saveBegin', { name, mime: blob.type || 'application/octet-stream' }, 'Shell') as { id: string };
  try {
    for (let at = 0; at < blob.size; at += SAVE_PIECE) {
      const bytes = new Uint8Array(await blob.slice(at, at + SAVE_PIECE).arrayBuffer());
      await call('saveWrite', { id, data: base64(bytes) }, 'Shell');
    }
    const done = await call('saveFinish', { id, name, toast }, 'Shell') as { name?: string };
    return done.name || name;
  } catch (e) {
    await call('saveAbort', { id }, 'Shell')?.catch(() => {});
    throw e;
  }
}

// System notifications, which the WebView has no API for. Permission values as the web's.
export function androidCanNotify(): boolean {
  return hasNative('Shell', 'notifyPoke');
}

export async function androidNotifyPermission(ask: boolean): Promise<NotificationPermission> {
  const r = await call(ask ? 'askNotify' : 'notifyPermission', {}, 'Shell') as { permission?: NotificationPermission };
  return r.permission ?? 'denied';
}

export function androidNotifyPoke(title: string, body: string, channel: string): void {
  call('notifyPoke', { title, body, channel }, 'Shell')?.catch(() => {});
}
