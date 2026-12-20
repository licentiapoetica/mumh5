import { desktop } from './native.ts';
import { store } from './settings.svelte.ts';
import { androidCanNotify, androidNotifyPermission, androidNotifyPoke } from './android-shell.ts';
import { t } from './i18n.svelte.ts';

// The Android app's WebView has no Notification API; the app posts them instead
const android = androidCanNotify();
const supported = () => android || typeof Notification !== 'undefined';
// The app's answer is asynchronous; this is the last one, read once at start and after each ask
let androidPermission: NotificationPermission = 'default';
if (android) void androidNotifyPermission(false).then(p => { androidPermission = p; }, () => {});

// What the system allows; the desktop app always does, a browser asks the user once
export function notifyPermission(): NotificationPermission | 'unsupported' {
  if (android) return androidPermission;
  return supported() ? Notification.permission : 'unsupported';
}

// Must run from a click: browsers ignore or block requests without one
export async function askNotifyPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (android) return androidPermission = await androidNotifyPermission(true).catch(() => androidPermission);
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'default') await Notification.requestPermission().catch(() => 'default');
  return Notification.permission;
}

// A system notification for a poke. Only while the window is not focused: in front of you
// the popup says it already. Silent, since the poke sound plays anyway. The same tag means a
// flood of pokes replaces one notification instead of stacking up.
export function notifyPoke(title: string, body: string): void {
  if (!store.settings.pokeNotify || !supported()) return;
  if (android) {
    // The app decides whether it is in front and checks its permission, which can change in
    // Android's settings at any time
    androidNotifyPoke(title, body, t('android.pokeChannel'));
    return;
  }
  if (document.hasFocus()) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, tag: 'mumh5-poke', silent: true });
    n.onclick = () => {
      if (desktop) desktop.showWindow();
      else window.focus();
      n.close();
    };
  } catch {
    // Some browsers only allow notifications from a service worker; the popup is still there
  }
}
