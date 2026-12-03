/* MITSConnect service worker — offline shell + Web Push display.
 *
 * Two jobs only:
 *   1. OFFLINE: cache same-origin static assets (stale-while-revalidate) and
 *      serve navigations from cache when the network is gone. Cross-origin
 *      traffic (Firestore, gstatic SDK, fonts) is NEVER touched — the app must
 *      always talk to Firebase live.
 *   2. PUSH: display reminders pushed by scripts/send-reminders.mjs (data-only
 *      FCM messages) and open the right page when the user taps one.
 *
 * Bump VERSION whenever you change this file so clients drop old caches.
 */
const VERSION = "mitsconnect-v16";
const STATIC_CACHE = `${VERSION}-static`;
const PAGE_CACHE = `${VERSION}-pages`;

const OFFLINE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#050824">
<title>Offline · MITSConnect</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#050824;
       color:#eef0ff;font:16px/1.6 system-ui,sans-serif;text-align:center;padding:24px}
  .card{max-width:420px;background:#0d1240;border:1px solid rgba(120,130,255,.25);
        border-radius:18px;padding:32px 28px}
  h1{font-size:22px;margin:0 0 10px}p{color:#a8acd8;margin:0 0 18px;font-size:14px}
  a{display:inline-block;padding:10px 20px;border-radius:10px;text-decoration:none;
    background:linear-gradient(110deg,#594cff,#8b4dff);color:#fff;font-weight:600;font-size:14px}
</style></head>
<body><div class="card">
  <h1>You're offline</h1>
  <p>MITSConnect needs a connection to load live clubs, events and RSVPs.
     Check your network and try again.</p>
  <a href="./Dashboard.html">Retry</a>
</div></body></html>`;

/* ------------------------------------------------------------------ */
/* install / activate                                                  */
/* ------------------------------------------------------------------ */

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) =>
        // Tiny guaranteed shell — every entry exists in the repo, so addAll
        // cannot fail the whole install.
        cache.addAll([
          "manifest.json",
          "assets/mits-logo.png",
          "assets/icons/icon-192.png",
          "assets/icons/icon-512.png",
          // Vendored QR encoder: pre-cached so the venue check-in QR renders
          // even with no internet at the venue.
          "assets/vendor/qrcode-generator.js"
        ])
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !key.startsWith(VERSION))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

/* ------------------------------------------------------------------ */
/* fetch — same-origin GET only                                        */
/* ------------------------------------------------------------------ */

function putQuiet(cacheName, request, response) {
  // preview-server sends Cache-Control: no-store; some browsers may refuse to
  // store such responses. Never let caching break the live fetch path.
  return caches
    .open(cacheName)
    .then((cache) => cache.put(request, response))
    .catch(() => {});
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Firestore, gstatic, fonts, unpkg → always live, never cached.
  if (url.origin !== self.location.origin) return;

  // Pages: network first, cache fallback, branded offline page last.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) putQuiet(PAGE_CACHE, request, response.clone());
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then(
              (cached) =>
                cached ||
                new Response(OFFLINE_HTML, {
                  headers: { "Content-Type": "text/html; charset=utf-8" }
                })
            )
        )
    );
    return;
  }

  // Code (js/css/json): network first, cache fallback. Security- and role-
  // critical modules (firebase-init.js carries the DEFAULT_ADMIN_EMAILS list)
  // must never be masked by a stale cache — a cached copy without an admin's
  // email wrongly shows "Access Denied" on the Mentor tab. Offline still works
  // via the cached copy.
  if (/\.(?:js|mjs|css|json)$/.test(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) putQuiet(STATIC_CACHE, request, response.clone());
          return response;
        })
        .catch(() =>
          caches.match(request).then(
            (cached) =>
              cached ||
              new Response("", { status: 503, statusText: "Offline" })
          )
        )
    );
    return;
  }

  // Remaining static assets (img/manifest/fonts): stale-while-revalidate.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) putQuiet(STATIC_CACHE, request, response.clone());
          return response;
        })
        .catch(() => cached);
      return (
        cached ||
        network.then(
          (response) =>
            response ||
            new Response("", { status: 503, statusText: "Offline" })
        )
      );
    })
  );
});

/* ------------------------------------------------------------------ */
/* push — data-only FCM messages from scripts/send-reminders.mjs       */
/* ------------------------------------------------------------------ */

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "MITSConnect", body: event.data ? event.data.text() : "" };
  }

  // Data-only messages arrive flat ({title, body, url, tag}); be defensive and
  // also accept the FCM notification shape in case someone sends that later.
  const note = payload.notification || payload.data || payload;
  const title = note.title || payload.title || "MITSConnect";
  const body = note.body || payload.body || "";
  const data = payload.data || payload;
  const url = data.url || "./Dashboard.html";
  const tag = data.tag || "mitsconnect-reminder";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "assets/mits-logo.png",
      badge: "assets/mits-logo.png",
      data: { url },
      tag,
      renotify: false
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    (event.notification.data && event.notification.data.url) || "./Dashboard.html",
    self.location.href
  ).href;

  event.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if ("focus" in client) {
            client.focus();
            if ("navigate" in client && client.url !== target) {
              return client.navigate(target).catch(() => {});
            }
            return;
          }
        }
        return clients.openWindow(target);
      })
  );
});
