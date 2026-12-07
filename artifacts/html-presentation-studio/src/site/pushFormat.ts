// Pure helpers for browser notifications (no DOM, no network), unit tested in tests/push-format.test.cjs.

/** The server's VAPID public key (base64url) as the bytes pushManager.subscribe wants. */
export function urlBase64ToBytes(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export function sameBytes(a: ArrayBuffer | Uint8Array | null | undefined, b: Uint8Array) {
  if (!a) return false;
  const left = a instanceof Uint8Array ? a : new Uint8Array(a);
  return left.length === b.length && left.every((byte, index) => byte === b[index]);
}

/**
 * Where to look when the browser has shown a notification and nothing appeared: the operating system has its own
 * switch per app, and a Do Not Disturb mode, and a page cannot see either. Named for the browser and system in use
 * so the steps can be followed as written.
 */
export function systemNotificationHelp(userAgent: string, touchPoints = 0): { browser: string; system: string; steps: string[] } {
  const browser = /Edg\//.test(userAgent) ? 'Microsoft Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
    : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Chrome\//.test(userAgent) ? 'Google Chrome'
    : /Safari\//.test(userAgent) ? 'Safari'
    : 'your browser';
  // iPadOS reports itself as a Mac; the touch points give it away.
  const ios = /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  if (ios) {
    return { browser, system: 'iOS', steps: [
      'Open Settings, then Notifications, and choose this site’s Home Screen app.',
      'Turn on Allow Notifications, with Banners selected.',
      'Check that no Focus (Do Not Disturb) is on: swipe down from the top right and look at Focus.',
    ] };
  }
  if (/Android/.test(userAgent)) {
    return { browser, system: 'Android', steps: [
      `Open Settings, then Apps, then ${browser}, then Notifications, and allow them.`,
      'Check that Do Not Disturb is off in the quick settings.',
    ] };
  }
  if (/Windows/.test(userAgent)) {
    return { browser, system: 'Windows', steps: [
      'Open Windows Settings, then System, then Notifications.',
      `Make sure Notifications is on at the top, then find ${browser} in the list of apps and switch it on.`,
      'Check that Do not disturb is off (the bell at the right end of the taskbar).',
    ] };
  }
  if (/Macintosh|Mac OS X/.test(userAgent)) {
    return { browser, system: 'macOS', steps: [
      `Open System Settings, then Notifications, then ${browser}, and turn on Allow notifications.`,
      'Check that no Focus (Do Not Disturb) is on, in Control Centre at the top right.',
    ] };
  }
  return { browser, system: 'your system', steps: [
    `Open your system’s notification settings and allow notifications from ${browser}.`,
    'Check that Do Not Disturb is off.',
  ] };
}
