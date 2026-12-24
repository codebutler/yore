// pc PR-preview Worker — overlay/union filesystem in front of one R2 bucket.
//
// The bucket holds two kinds of layers:
//   base/<path>      one shared copy of `main` (synced by preview-base-sync.yml)
//   pr-<N>/<path>    ONLY the files a PR changes vs main (synced by pr-preview.yml)
//
// A request for /pr-<N>/<path> resolves like a union mount: try the PR's
// overlay first, fall back to base/. So a preview only stores its diff, and the
// big vendored blobs (linux-wasm store, soundfonts) live once in base/ and are
// shared by every preview. Deletions in a PR are expressed with a whiteout
// marker object (pr-<N>/<path>.yore-whiteout) so absence still falls through to
// base correctly — the marker forces a 404 instead.
//
// The Worker also stamps every response with COOP/COEP/CORP so the preview is
// cross-origin isolated (SharedArrayBuffer → Terminal's WASI bridge), which a
// plain R2 public bucket URL cannot do.
//
// Bindings: env.PREVIEWS (base/ + pr-<N>/ layers) and env.PACKAGES (disc
// packages, flattened to <id>/<version>.iso). Configured in wrangler.toml.

const WHITEOUT_SUFFIX = ".yore-whiteout";

const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

// Minimal content-type table — R2 object metadata may not carry one, and the
// desktop is picky about module/wasm MIME types.
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  wasm: "application/wasm",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  map: "application/json; charset=utf-8",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  sf2: "application/octet-stream",
  txt: "text/plain; charset=utf-8",
  wasm4: "application/octet-stream",
  iso: "application/x-iso9660-image",
};

function contentType(path) {
  const ext = path.split(".").pop().toLowerCase();
  return TYPES[ext] || "application/octet-stream";
}

function withHeaders(body, init, path, extra) {
  const headers = new Headers(init?.headers);
  for (const [k, v] of Object.entries(ISOLATION_HEADERS)) headers.set(k, v);
  if (path && !headers.has("Content-Type")) {
    headers.set("Content-Type", contentType(path));
  }
  if (extra) for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(body, { ...init, headers });
}

// A /packages 404 carries the same CORS header as a 200, so the page can READ
// it: a channel resolver tells "not published yet" (a real 404 for
// <id>/latest.json) from "can't reach the package host" (the fetch throws).
// Without the header a cross-origin 404 is a CORS failure, indistinguishable
// from being offline. Not cached: a package can be published later.
function packageNotFound(key) {
  return withHeaders(`Not found: ${key}\n`, { status: 404 }, "x.txt", {
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  });
}

// Bytes these routes pass on are read by programs, and come from elsewhere.
// Opened as a page, they run no scripts and have an origin of their own, not
// the one every preview shares.
const PASSED_ON = new Set(["packages", "cachix", "wine-assembly", "archive"]);

function asData(response) {
  response.headers.set("Content-Security-Policy", "sandbox");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

/** Cloudflare keeps what is there for `seconds`, and no other answer: with
 *  `cacheTtl` a "not found" is kept as long, whatever its headers say. */
const keep = (seconds) => ({
  cacheEverything: true,
  cacheTtlByStatus: { "200-299": seconds, "300-599": -1 },
});

const YEAR = 31536000;
const BRIEF = 300;

const MAX_REDIRECTS = 5;

/** Whether `url` is the Internet Archive or one of its file servers. */
function isArchive(url) {
  return (
    url.protocol === "https:" &&
    (url.hostname === "archive.org" || url.hostname.endsWith(".archive.org"))
  );
}

/** Fetches an Internet Archive file. A download is answered with a redirect
 *  to one of its file servers; one that leads to another host is not
 *  followed. Null when there is nothing to pass on. */
async function fetchArchive(address, method) {
  let url = new URL(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isArchive(url)) return null;
    const res = await fetch(url.href, {
      method,
      redirect: "manual",
      cf: keep(86400),
    });
    const location = res.headers.get("Location");
    if (res.status < 300 || res.status >= 400 || !location) return res;
    url = new URL(location, url);
  }
  return null;
}

// Look a path up across the overlay then base. Returns the R2 object, or null
// (genuinely missing), or "whiteout" (deleted by the PR).
async function lookup(bucket, layer, path) {
  // Overlay whiteout wins — the PR deleted this file.
  if (await bucket.head(`${layer}/${path}${WHITEOUT_SUFFIX}`)) return "whiteout";
  const overlay = await bucket.get(`${layer}/${path}`);
  if (overlay) return overlay;
  return bucket.get(`base/${path}`);
}

export default {
  async fetch(request, env) {
    const layer = decodeURIComponent(new URL(request.url).pathname).split("/").filter(Boolean)[0];
    const response = await serve(request, env);
    return PASSED_ON.has(layer) ? asData(response) : response;
  },
};

async function serve(request, env) {
  const url = new URL(request.url);
  let pathname = decodeURIComponent(url.pathname);

  // Root: a small index of nothing useful — point people at a PR.
  if (pathname === "/" || pathname === "") {
    return withHeaders("pc PR previews are served at /pr-<number>/\n", { status: 404 }, "x.txt");
  }

  // First segment is the layer: pr-<N> (or "base" for direct inspection).
  const segs = pathname.replace(/^\/+/, "").split("/");
  const layer = segs[0];

  // Disc packages (issue #288): immutable, versioned .iso objects served
  // straight from R2. The app fetches these cross-origin (its origin —
  // codebutler.github.io or localhost — differs from this Worker), so the
  // bytes need BOTH CORP (to be loadable under COEP require-corp, stamped by
  // withHeaders) AND CORS Access-Control-Allow-Origin (so a default-mode
  // fetch() can read the body). These are public immutable assets with no
  // credentials, so `*` is safe. A simple GET with no custom request headers
  // doesn't preflight, so no OPTIONS handler is needed.
  if (layer === "packages") {
    // Flattened in the dedicated pc-packages bucket: drop the /packages
    // URL segment → key is <id>/<version>.iso (env.PACKAGES).
    const key = segs.slice(1).join("/");
    // Byte-range "parts" for a streamed raw disk image (#641): pc's disk
    // streaming (v86 + the derived qemu profile) fetches copy.sh-style part
    // URLs <id>/<start>-<end>.img. Synthesize those from ONE stored object
    // (<id>/disk.img) via an R2 Range read — so a multi-GB guest disk is a
    // single immutable object, not thousands of pre-split parts. Used to
    // re-host proprietary images copy.sh doesn't serve (Windows XP; see
    // mirror-winxp-disc.yml) with the CORP+CORS the COEP page needs.
    const part = key.match(/^(.+)\/(\d+)-(\d+)\.img$/);
    if (part) {
      const offset = Number(part[2]);
      const length = Number(part[3]) - offset;
      const ranged = await env.PACKAGES.get(`${part[1]}/disk.img`, { range: { offset, length } });
      if (!ranged) return packageNotFound(`${part[1]}/disk.img`);
      return withHeaders(ranged.body, { status: 200 }, "x.img", {
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
        ETag: ranged.httpEtag,
      });
    }
    const obj = await env.PACKAGES.get(key);
    if (!obj) return packageNotFound(key);
    // The channel pointer (packages/<id>/latest.json) is MUTABLE — overwritten
    // on every republish — so it must not be cached; the versioned .iso / nar
    // objects under it stay immutable. (#315)
    const isPointer = key.endsWith("/latest.json");
    // Wire compression for the heavy payloads (issue #297). The .iso/.nar
    // content-types aren't in Cloudflare's auto-compress whitelist, but
    // setting Content-Encoding explicitly makes the Workers runtime gzip the
    // body for us (encodeBody defaults to "automatic" — it compresses to MATCH
    // the header; we hand it the RAW body, NOT pre-gzipped). The client's
    // fetch() transparently decodes, so the sha256 still verifies over the
    // decompressed bytes. Skip the tiny mutable pointer; Vary so the CDN keeps
    // the encoded/identity variants separate.
    const wantsGzip = /\bgzip\b/.test(request.headers.get("Accept-Encoding") || "");
    const gzip = wantsGzip && !isPointer;
    return withHeaders(obj.body, { status: 200 }, key, {
      "Cache-Control": isPointer ? "no-cache" : "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
      ETag: obj.httpEtag,
      ...(gzip ? { "Content-Encoding": "gzip", Vary: "Accept-Encoding" } : {}),
    });
  }

  // Guest nix-cache (nix-wasm#78): serve the in-guest Nix binary cache as ONE
  // unified store where the heavy nars + narinfos come straight from Cachix
  // (nix-wasm.cachix.org — the host build cache; no second copy in R2), and only
  // the small nix-wasm-specific index files (pkgs.nix / paths.nix) come from R2.
  // The guest's nix-cache.js uses a SINGLE baseUrl, and a narinfo's `URL:` field
  // is relative (nar/<hash>.nar.zst), so narinfo+nar MUST share one base — hence
  // both are fronted through this route. Layout: /cachix/<v>/<rest> where <v>
  // namespaces the per-channel mutable index files in R2 (pc-packages bucket,
  // linux/<v>/nix-cache/) while the Cachix store is content-addressed
  // (version-independent).
  // The guest fetches cross-origin under COEP require-corp, so every response
  // needs CORP (withHeaders) + CORS Access-Control-Allow-Origin (public,
  // credential-free → `*`). require-sigs=false in the guest, so no key config.
  if (layer === "cachix") {
    const v = segs[1];
    const rest = segs.slice(2).join("/");
    if (!v || !rest) return withHeaders("Not found\n", { status: 404 }, "x.txt");
    const isHead = request.method === "HEAD";

    // pkgs.nix / paths.nix: nix-wasm artifacts (not in Cachix) → R2, versioned.
    if (rest === "pkgs.nix" || rest === "paths.nix") {
      // Flattened pc-packages bucket: linux/<v>/nix-cache/<file> (env.PACKAGES).
      const key = `linux/${v}/nix-cache/${rest}`;
      const obj = isHead ? await env.PACKAGES.head(key) : await env.PACKAGES.get(key);
      if (!obj) return withHeaders(isHead ? null : `Not found: ${key}\n`, { status: 404 }, "x.txt");
      return withHeaders(isHead ? null : obj.body, { status: 200 }, rest, {
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
        ETag: obj.httpEtag,
      });
    }

    // Everything else (nix-cache-info, <hash>.narinfo, nar/<hash>.nar.zst) →
    // proxy Cachix, re-stamped. 404 is normal (nix HEAD-probes narinfo presence)
    // and must NOT be cached (a path can be pushed later). A nar never changes
    // under its name. A narinfo does: a path that was dropped and built again
    // has a new nar, and the old one is gone. So only nars are kept for long.
    // `v` is only an address of its own, past what was kept under another.
    const isNar = rest.startsWith("nar/");
    const res = await fetch(`https://nix-wasm.cachix.org/${rest}?v=${isNar ? 2 : 3}`, {
      method: isHead ? "HEAD" : "GET",
      cf: keep(isNar ? YEAR : BRIEF),
    });
    const ok = res.status === 200;
    return withHeaders(isHead || !ok ? null : res.body, { status: res.status }, rest, {
      "Cache-Control": !ok
        ? "no-store"
        : isNar
          ? `public, max-age=${YEAR}, immutable`
          : `public, max-age=${BRIEF}`,
      "Access-Control-Allow-Origin": "*",
    });
  }

  // Wine Demos asset proxy: the berrry-wine demo site hosts the example
  // Win98 exes/DLLs/data files, but sends neither CORS nor CORP headers —
  // unfetchable from the COEP require-corp desktop. Proxy it re-stamped
  // (same shape as the Cachix proxy above). Upstream content is mutable
  // (no versioned paths), so cache briefly rather than immutably. GET/HEAD
  // only — this is a read-only mirror.
  if (layer === "wine-assembly") {
    const rest = segs.slice(1).join("/");
    const isHead = request.method === "HEAD";
    if (!rest || (request.method !== "GET" && !isHead)) {
      return withHeaders("Not found\n", { status: 404 }, "x.txt");
    }
    const res = await fetch(`https://wine-assembly.berrry.app/${rest}`, {
      method: isHead ? "HEAD" : "GET",
      cf: keep(3600),
    });
    const ok = res.status === 200;
    return withHeaders(isHead || !ok ? null : res.body, { status: ok ? 200 : res.status }, rest, {
      "Cache-Control": ok ? "public, max-age=3600" : "no-store",
      "Access-Control-Allow-Origin": "*",
    });
  }

  // Internet Archive asset proxy: the Flash app browses IA's curated
  // "Software Library: Flash Games" collection. The catalog/search endpoints
  // (advancedsearch.php, /metadata/<id>) already send Access-Control-Allow-
  // Origin:* so the app hits those directly — but the two BINARY endpoints
  // send neither CORS nor CORP, so they're unfetchable from the COEP
  // require-corp desktop and must be proxied re-stamped (same shape as the
  // berrry-wine proxy above):
  //   /archive/download/<id>/<file>  → the .swf bytes (archive.org/download/…)
  //   /archive/img/<id>              → the item thumbnail (archive.org/services/img/…)
  // IA items are effectively immutable per (id, file), so cache a day. GET/HEAD
  // only — read-only mirror.
  if (layer === "archive") {
    const kind = segs[1]; // "download" | "img"
    const isHead = request.method === "HEAD";
    if (request.method !== "GET" && !isHead) {
      return withHeaders("Not found\n", { status: 404 }, "x.txt");
    }
    let upstream = null;
    const named = segs.slice(2);
    const plain = named.every((seg) => seg !== "" && seg !== "." && seg !== "..");
    if (kind === "download" && named.length >= 2 && plain) {
      // <id>/<file…> — re-encode (IA filenames carry spaces/parens), each
      // part by itself: a "?" or a "#" is a part of a name here.
      upstream = `https://archive.org/download/${named.map(encodeURIComponent).join("/")}`;
    } else if (kind === "img" && named.length === 1 && plain) {
      upstream = `https://archive.org/services/img/${encodeURIComponent(segs[2])}`;
    }
    if (!upstream) return withHeaders("Not found\n", { status: 404 }, "x.txt");
    const res = await fetchArchive(upstream, isHead ? "HEAD" : "GET");
    if (!res) return withHeaders("Not found\n", { status: 404 }, "x.txt");
    const ok = res.status === 200;
    // Preserve the upstream content-type (withHeaders' extension guess is
    // wrong for the extensionless /img/<id> route and .swf isn't in TYPES).
    const ct = res.headers.get("Content-Type");
    return withHeaders(isHead || !ok ? null : res.body, { status: ok ? 200 : res.status }, null, {
      "Cache-Control": ok ? "public, max-age=86400" : "no-store",
      "Access-Control-Allow-Origin": "*",
      ...(ct ? { "Content-Type": ct } : {}),
    });
  }

  if (!/^pr-\d+$/.test(layer) && layer !== "base") {
    return withHeaders("Not found\n", { status: 404 }, "x.txt");
  }

  // Redirect /pr-<N> → /pr-<N>/ so relative asset paths resolve correctly.
  if (segs.length === 1) {
    return new Response(null, {
      status: 308,
      headers: { Location: `${url.origin}/${layer}/${url.search}` },
    });
  }

  let rest = segs.slice(1).join("/");
  if (rest === "" || rest.endsWith("/")) rest += "index.html";

  let obj = await lookup(env.PREVIEWS, layer, rest);

  // Directory-style request that wasn't a file → try its index.html.
  if (!obj && !rest.includes(".")) {
    obj = await lookup(env.PREVIEWS, layer, `${rest}/index.html`);
    if (obj && obj !== "whiteout") rest = `${rest}/index.html`;
  }

  if (!obj || obj === "whiteout") {
    // 404 a genuinely missing asset. (No SPA-style fallback to index.html:
    // pc serves real files for every path, so returning HTML here would make
    // a missing module fail with a confusing "MIME type text/html" error
    // instead of an honest 404 you can see in the Network tab.)
    return withHeaders(`Not found: ${rest}\n`, { status: 404 }, "x.txt");
  }

  const cache =
    rest.endsWith(".html") || rest.endsWith("preview-stamp.json")
      ? "no-store"
      : "public, max-age=300";

  return withHeaders(obj.body, { status: 200 }, rest, {
    "Cache-Control": cache,
    ETag: obj.httpEtag,
  });
}
