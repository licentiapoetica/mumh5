// The Tauri Android host keeps voice and its notification alive with the screen off.
import { connLog } from './conn-log.svelte.ts';
import { invoke } from '@tauri-apps/api/core';
import { addPluginListener } from '@tauri-apps/api/core';
export function inAndroidShell(): boolean { return '__TAURI_INTERNALS__' in globalThis && /Android/.test(navigator.userAgent); }
let onStarted: (() => void) | null = null;
export function androidVoiceOnStarted(fn: () => void): void { onStarted = fn; }
export function androidVoiceStart(text = 'In voice'): void {
 if (!inAndroidShell()) return;
 void invoke<{batteryExempt:boolean}>('plugin:voice|start', { text }).then(r => { onStarted?.(); connLog.add(`android voice service started, battery optimization ${r.batteryExempt ? 'off' : 'on'}`); }, e => connLog.add(`android voice service failed: ${String(e)}`));
}
export function androidVoiceStop(): void { if (inAndroidShell()) void invoke('plugin:voice|stop').catch(() => {}); }
export function androidVoiceListen(fn: (action: string) => void): boolean {
 if (!inAndroidShell()) return false;
 void addPluginListener<{ action: string }>('voice', 'action', e => fn(e.action)); return true;
}
// The button labels (mute ... leave) are in the page's language; the plugin does not show them yet,
// so only what it reads goes over
export function androidVoiceUpdate(state: {
 text: string; muted: boolean; deafened: boolean;
 mute: string; unmute: string; deafen: string; undeafen: string; leave: string;
}): void {
 const { text, muted, deafened } = state;
 if (inAndroidShell()) void invoke('plugin:voice|update', { text, muted, deafened }).catch(() => {});
}
