// Service worker for following a run (https://agenticweb.tools/r/{id}). It does two things: show the notification
// for a push, and open the run's page when the notification is clicked. No caching and no fetch handler, so it never
// sits between the site and the network.

const RUN_ID = /^[A-Za-z0-9]{6,32}$/;

// Take over at once: there is no cached state an older version could leave inconsistent.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Paths are resolved against the registration scope, so they stay on this origin whatever a payload says, and hold
// if the site is ever served under a base path.
const sitePath = path => new URL(path, self.registration.scope);
// A run's own page, or the Run Page overview when there is no usable id.
const runPath = runId => sitePath(runId ? `r/${runId}` : 'runs');
const checkedRunId = data => (data && data.kind === 'run' && typeof data.runId === 'string' && RUN_ID.test(data.runId) ? data.runId : null);

self.addEventListener('push', event => {
  let data = {};
  try {
    const parsed = event.data ? event.data.json() : null;
    // JSON that is not an object (null, a number, a string) is treated like no payload at all.
    if (parsed && typeof parsed === 'object') data = parsed;
  } catch { /* not JSON: fall through to the generic notification */ }
  // The payload's text was written by an agent or typed by a person. It is only ever shown as notification text.
  const runId = checkedRunId(data);
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.slice(0, 160) : 'An update on a run you follow';
  const body = typeof data.body === 'string' ? data.body.slice(0, 300) : '';

  event.waitUntil(Promise.all([
    // A push must always end in a visible notification (userVisibleOnly), whatever the payload looked like.
    self.registration.showNotification(title, {
      body,
      icon: sitePath('icon-192.png').href,
      // One notification per run: newer news replaces older, and alerts again.
      tag: runId ? `run-${runId}` : undefined,
      renotify: !!runId,
      data: { kind: 'run', runId },
    }),
    // A run page that is already open refreshes at once instead of waiting for its next poll.
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(clients => clients.forEach(client => client.postMessage({ type: 'ab-run', runId })))
      .catch(() => {}),
  ]));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  // Always this site's own run page, built from the checked run id. Nothing else in the payload can name a place.
  const target = runPath(checkedRunId(event.notification.data));

  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    const open = clients.find(client => {
      const url = new URL(client.url);
      return url.origin === target.origin && url.pathname === target.pathname;
    });
    return open ? open.focus() : self.clients.openWindow(target.href);
  }));
});
