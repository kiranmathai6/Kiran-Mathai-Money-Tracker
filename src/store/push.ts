/**
 * Phone reminders (Web Push). This device subscribes once; the subscription is stored in
 * the owner's Supabase (push_subscriptions, protected by row level security). A scheduled
 * GitHub job (.github/workflows/reminders.yml) asks the database what is due and sends the
 * notifications — free, and works while the app is closed.
 * iPhone: works once the app is added to the Home Screen (iOS 16.4+).
 */
import { signal } from '@preact/signals';
import { getClient } from './sync';

export const VAPID_PUBLIC_KEY: string = import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '';
export const pushState = signal<'unsupported' | 'off' | 'on' | 'blocked' | 'needs-install'>('off');

function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}
function standalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
}

export async function refreshPushState() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    pushState.value = isIOS() && !standalone() ? 'needs-install' : 'unsupported';
    return;
  }
  if (Notification.permission === 'denied') {
    pushState.value = 'blocked';
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  pushState.value = sub ? 'on' : 'off';
}

function keyBytes(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function idFor(endpoint: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Returns a message for the user (empty string on success). */
export async function enablePush(): Promise<string> {
  if (!VAPID_PUBLIC_KEY) return 'Reminders aren’t switched on for this app yet (setup step pending).';
  const c = await getClient();
  if (!c) return 'Sign in to cloud sync first — reminders are sent from your database.';
  const { data: u } = await c.auth.getUser();
  if (!u.user) return 'Sign in to cloud sync first.';
  if (Notification.permission !== 'granted') {
    const p = await Notification.requestPermission();
    if (p !== 'granted') {
      await refreshPushState();
      return 'Notifications weren’t allowed. You can allow them in your phone’s settings for this app.';
    }
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) as BufferSource }));
  const j = sub.toJSON();
  const { error } = await c.from('push_subscriptions').upsert(
    { user_id: u.user.id, id: await idFor(sub.endpoint), endpoint: sub.endpoint, p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '', device: navigator.userAgent.slice(0, 120), updated_at: new Date().toISOString(), deleted: false },
    { onConflict: 'user_id,id' },
  );
  if (error) return 'Couldn’t save reminders: ' + error.message;
  await refreshPushState();
  return '';
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    const c = await getClient();
    if (c) {
      const { data: u } = await c.auth.getUser();
      if (u.user) await c.from('push_subscriptions').upsert({ user_id: u.user.id, id: await idFor(sub.endpoint), endpoint: sub.endpoint, p256dh: '', auth: '', updated_at: new Date().toISOString(), deleted: true }, { onConflict: 'user_id,id' });
    }
    await sub.unsubscribe();
  }
  await refreshPushState();
}

/** Number on the app icon = things waiting for you (pay to enter, entries to confirm). */
export function setBadge(n: number) {
  const nav = navigator as any;
  try {
    if (n > 0) nav.setAppBadge?.(n);
    else nav.clearAppBadge?.();
  } catch {
    /* not supported */
  }
}
