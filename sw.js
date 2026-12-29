// Service worker: transpile .ts/.tsx on the fly + defeat GitHub Pages'
// fixed `Cache-Control: max-age=600`.
//
// pc is incrementally adopting .ts/.tsx source with no on-disk build step. This
// SW intercepts same-origin .ts/.tsx GETs and transpiles them via the vendored
// sucrase bundle (type-strip, plus JSX → `h(…)` in a .tsx). Transpilation is
// uncached in Phase 0 — every request transpiles fresh so the edit→reload loop
// stays instant. The transform options below MUST stay in sync with
// sdk/platform/transpile.ts (the headless-testable twin); the SW inlines them
// because a SW module importing transpile.ts would itself be a .ts file the SW
// can't transpile to bootstrap. The all-.js v1 tree is untouched: a request
// that doesn't end in .ts/.tsx falls straight through to the revalidation path.
//
// For everything else: Pages serves every file with a 10-minute freshness
// window and stable filenames (no build step / content hashing), so a normal
// reload inside that window replays the cached HTML/JS/CSS — which is why only a
// hard-refresh showed a new deploy. This SW forces every same-origin GET to
// revalidate with the origin (`cache: 'no-cache'` → conditional request, cheap
// 304 when unchanged, full 200 when the deploy changed), so an ordinary reload
// always reflects the latest push. No Cache Storage is used, so there is no
// stale-forever failure mode and no offline support (same as before this SW).
//
// Relative to the SW's own URL (not root-absolute): the app is served under a
// base path on GitHub Pages (https://yore.computer/, PR previews), and a SW module's
// imports are NOT remapped by the page's import map — so "/vendor/…" would 404
// off the origin root. "./vendor/…" resolves against the SW's location.
import { transform } from "./vendor/sucrase/sucrase.mjs";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Cross-origin isolation — this SW OWNS it (issue #625). gh-pages can't send
// COOP/COEP, so this worker stamps the headers on every same-origin response,
// documents included: boot.js registers this worker before importing any
// module, and on hosts without native headers the first visit reloads once so
// the document itself is served through here → crossOriginIsolated. (This
// subsumed the old coi-serviceworker bootstrap — one worker, one job, no
// two-registration flap. dev-server.py sends the headers natively, so the
// stamp is a no-op difference there.)
// `status 0` / opaqueredirect responses pass through untouched (navigation
// redirects — reconstructing them breaks redirect semantics).
// Null-body statuses (101, 204, 205, 304) cannot take a non-null body: Safari 18
// exposes a non-null empty ReadableStream on some fetched 304/204 responses, so
// passing res.body throws `TypeError: Response cannot have a body with the given status`.
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function withIsolationHeaders(res) {
  if (res.status < 200 || res.type === "opaqueredirect") return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  const body = NULL_BODY_STATUSES.has(res.status) ? null : res.body;
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

// The one path that fetches what is elsewhere. What decides whether an address
// is on the web knows it (sdk/platform/web-address.ts), so no other does.
const MEDIA_PROXY = new URL("./media-proxy", self.location.href).pathname;

const LOCAL_MEDIA_CACHE = "yore-media-local-v1";
// What media may be loaded as: read with fetch(), shown or played. Never a
// page, a frame, a script, a style or anything else.
const MEDIA_USES = new Set(["", "image", "audio", "video", "track"]);
// Bound concurrent upstream fetches so cold/cached loads stay within HTTP/3
// QUIC stream windows and retry transient connection drops (e.g. Cloudflare
// HTTP/3 APPLICATION_CLOSE / NSURLErrorDomain -1005) before poisoning ESM.
const MAX_CONCURRENT_FETCHES = 24;
const RETRY_DELAYS_MS = [40, 120, 300];
let activeFetches = 0;
const fetchQueue = [];

async function withFetchSlot(run) {
  while (activeFetches >= MAX_CONCURRENT_FETCHES) {
    await new Promise((resolve) => fetchQueue.push(resolve));
  }
  activeFetches++;
  try {
    return await run();
  } finally {
    activeFetches--;
    const next = fetchQueue.shift();
    if (next) next();
  }
}

function isTransientFetchError(err, req) {
  if (req.signal && req.signal.aborted) return false;
  if (err && typeof err === "object" && err.name === "AbortError") return false;
  return err instanceof TypeError;
}

function isConditionalRequest(req) {
  return !!(
    req.headers &&
    typeof req.headers.has === "function" &&
    (req.headers.has("if-none-match") || req.headers.has("if-modified-since"))
  );
}

async function fetchWithRetry(req, init, readText) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withFetchSlot(async () => {
        let res = init ? await fetch(req, init) : await fetch(req);
        if (res.status === 304 && !isConditionalRequest(req)) {
          res = await fetch(req, { ...(init || {}), cache: "reload" });
        }
        if (!readText || !res.ok) return { res, text: null };
        const text = await res.text();
        return { res, text };
      });
    } catch (err) {
      if (!isTransientFetchError(err, req) || attempt >= RETRY_DELAYS_MS.length) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 20);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt] + jitter));
    }
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Let cross-origin requests (Google Fonts, unpkg, relays) pass through
  // untouched — only our own same-origin assets carry the stale-cache bug.
  if (url.origin !== self.location.origin) return;

  // Escape hatch B: same-origin Blossom fallback (PUT /media-upload).
  if (
    req.method === "PUT" &&
    (url.pathname.endsWith("/media-upload") || url.pathname.endsWith("media-upload"))
  ) {
    event.respondWith(mediaUpload(req, url));
    return;
  }
  if (req.method !== "GET") return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;

  if (url.pathname === self.location.pathname && url.search === "?profile-probe=1") {
    event.respondWith(new Response(null, { status: 204 }));
    return;
  }

  // Streaming Wasm compilation can reuse V8's on-disk code cache when the
  // browser receives the original HTTP response. Reconstructing that response
  // below loses the cache hit on the next launch. Same-origin fetches are
  // allowed under require-corp. Keep stamping documents and worker scripts.
  if (req.destination === "" && url.pathname.endsWith(".wasm")) return;

  const mediaMatch = url.pathname.match(/\/media\/([0-9a-f]{64})$/i);
  const proxied = url.pathname === MEDIA_PROXY;
  if ((mediaMatch || proxied) && !MEDIA_USES.has(req.destination)) {
    event.respondWith(new Response("not media", { status: 403 }));
    return;
  }
  if (proxied) {
    event.respondWith(mediaProxy(url).then(asMedia));
    return;
  }
  // Serve locally uploaded blobs (content-addressed).
  if (mediaMatch) {
    event.respondWith(mediaServe(mediaMatch[1]).then(asMedia));
    return;
  }
  if (url.pathname.endsWith(".ts") || url.pathname.endsWith(".tsx")) {
    // `?raw` passthrough: a sandbox host fetches app source untranspiled so it
    // can transpile to CommonJS itself (e.g. a SES Compartment evaluates a CJS
    // program with a host-controlled require, not a browser ESM import). Unused
    // today but harmless — kept for the later SES extraction.
    if (url.searchParams.has("raw")) {
      event.respondWith(
        fetchWithRetry(req, { cache: "no-cache" }, false).then(({ res }) =>
          withIsolationHeaders(res),
        ),
      );
      return;
    }
    event.respondWith(transpileAndServe(req, url.pathname));
    return;
  }
  // The vendored linux-wasm runtime also uses normal HTTP freshness for
  // its worker module graph. Its files are stable per deploy, and the kernel
  // spawns a fresh module Worker per guest task — each re-importing the same
  // ~11 modules (ring.js / blk-device.js / host-call.js / wl-device.js / …) —
  // so a single Linux boot fetches them ~1175× (≈105 task spawns). Forcing a
  // conditional revalidation on every one makes boot speed hostage to per-
  // request latency: fine on the gh-pages CDN (~6 s) but ~6× slower through the
  // PR-preview Worker (~32 s). Letting the HTTP cache serve the repeats
  // (default cache mode → respects the server max-age: 300 s preview / 600 s
  // live) collapses ~1175 round-trips to ~11/boot. Staleness window is bounded
  // by that max-age and self-heals on the next reload; an engine↔guest ABI
  // mismatch is independently caught by the linux channel's minEngine guard.
  if (url.pathname.includes("/vendor/linux-wasm/runtime/")) {
    event.respondWith(
      fetchWithRetry(req, undefined, false).then(({ res }) => withIsolationHeaders(res)),
    );
    return;
  }
  event.respondWith(
    fetchWithRetry(req, { cache: "no-cache" }, false).then(({ res }) => withIsolationHeaders(res)),
  );
});

async function mediaUpload(req, reqUrl) {
  // Same-origin upload escape hatch when public Blossom CORS fails.
  const MAX = 12 * 1024 * 1024;
  try {
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX) return new Response("too large", { status: 413 });
    const digest = await crypto.subtle.digest("SHA-256", buf);
    const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const mime = req.headers.get("Content-Type") || "application/octet-stream";
    const mediaPath = reqUrl.pathname.replace(/media-upload$/, "media/" + sha);
    const mediaUrl = reqUrl.origin + mediaPath;
    const headers = new Headers();
    headers.set("Content-Type", mime);
    headers.set("Cache-Control", "public, max-age=31536000");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    const stored = new Response(buf, { status: 200, headers });
    const cache = await caches.open(LOCAL_MEDIA_CACHE);
    await cache.put(new Request(mediaUrl), stored.clone());
    const out = new Headers();
    out.set("Content-Type", "application/json");
    out.set("Cross-Origin-Resource-Policy", "cross-origin");
    out.set("Cross-Origin-Embedder-Policy", "require-corp");
    out.set("Cross-Origin-Opener-Policy", "same-origin");
    return new Response(JSON.stringify({ sha256: sha, url: mediaUrl }), {
      status: 200,
      headers: out,
    });
  } catch (e) {
    return new Response(String(e && e.message ? e.message : e), { status: 500 });
  }
}

async function mediaServe(sha) {
  try {
    const cache = await caches.open(LOCAL_MEDIA_CACHE);
    // Match any scope path ending in /media/<sha>
    const keys = await cache.keys();
    const hit = keys.find((r) => new URL(r.url).pathname.endsWith("/media/" + sha));
    if (!hit) return new Response("not found", { status: 404 });
    const res = await cache.match(hit);
    return res || new Response("not found", { status: 404 });
  } catch (e) {
    return new Response(String(e && e.message ? e.message : e), { status: 500 });
  }
}

// Media is somebody else's bytes at an address of ours, of whatever type they
// were given. Were it ever opened as a page, it would run no scripts and have
// an origin of its own; a picture or a player is not affected.
function asMedia(res) {
  const headers = new Headers(res.headers);
  headers.set("Content-Security-Policy", "sandbox");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}

async function mediaProxy(reqUrl) {
  // COEP-safe fetch of remote https media. Caps size; stamps CORP so <img>
  // under require-corp can paint the response.
  const MAX = 12 * 1024 * 1024;
  try {
    const target = reqUrl.searchParams.get("url");
    if (!target) return new Response("missing url", { status: 400 });
    const u = new URL(target);
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      return new Response("only http(s)", { status: 400 });
    }
    const upstream = await fetch(u.href, { redirect: "follow" });
    if (!upstream.ok) {
      return new Response("upstream " + upstream.status, { status: 502 });
    }
    const buf = await upstream.arrayBuffer();
    if (buf.byteLength > MAX) return new Response("too large", { status: 413 });
    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("Content-Type") || "application/octet-stream");
    headers.set("Cache-Control", "public, max-age=86400");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    return new Response(buf, { status: 200, headers });
  } catch (e) {
    return new Response(String(e && e.message ? e.message : e), { status: 502 });
  }
}

async function transpileAndServe(req, pathname) {
  // Caching disabled in Phase 0 — transpile every request fresh.
  const { res, text: src } = await fetchWithRetry(req, { cache: "no-cache" }, true);
  if (!res.ok || src === null) return res;
  let code;
  try {
    code = transform(src, {
      // Type-strip; a .tsx also compiles JSX to the React bindings' `h(…)`
      // (classic runtime). Keep in sync with sdk/platform/transpile.ts.
      transforms: /\.tsx(\?|$)/.test(pathname) ? ["typescript", "jsx"] : ["typescript"],
      disableESTransforms: true,
      jsxPragma: "h",
      jsxFragmentPragma: "Fragment",
      production: true,
      filePath: pathname,
      sourceMapOptions: { compiledFilename: pathname },
    }).code;
  } catch (err) {
    // A sucrase syntax error would otherwise reject respondWith() and surface
    // as an opaque "Failed to load module script" with no file/line. Instead
    // serve a VALID module whose evaluation throws the real message (path +
    // location) so devtools points at the actual mistake.
    const msg = String((err && err.message) || err);
    console.error("[sw] transpile failed:", pathname, msg);
    code = "throw new SyntaxError(" + JSON.stringify("[transpile] " + pathname + ": " + msg) + ");";
  }
  return new Response(code, {
    headers: {
      "Content-Type": "text/javascript",
      "Cache-Control": "no-store",
      // Same isolation stamp as withIsolationHeaders — a transpiled module is
      // still a same-origin subresource under the require-corp document.
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}
