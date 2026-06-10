// Service worker: defeat GitHub Pages' fixed `Cache-Control: max-age=600`.
//
// Pages serves every file with a 10-minute freshness window and stable
// filenames (no build step / content hashing), so a normal reload inside
// that window replays the cached HTML/JS/CSS — which is why only a
// hard-refresh showed a new deploy. This SW forces every same-origin GET to
// revalidate with the origin (`cache: 'no-cache'` → conditional request,
// cheap 304 when unchanged, full 200 when the deploy changed), so an
// ordinary reload always reflects the latest push. No Cache Storage is
// used, so there is no stale-forever failure mode and no offline support
// (same as before this SW existed).

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  // Let cross-origin requests (Google Fonts, unpkg, relays) pass through
  // untouched — only our own same-origin assets carry the stale-cache bug.
  if (new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req, { cache: "no-cache" }));
});
