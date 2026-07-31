# Chirp Phase 3 — Media, Notifications, Tray, Blocking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the Chirp microblog with attached images, a Notifications tab + app-owned tray icon, and blocking — the four deferred items from §6–§8 of the design spec.

**Architecture:** Builds on the Phase 1/2 spine (`js/chirp/` service + `js/apps/chirp/` app). Images ride as a signed `media: { hash, mime, w, h }` **reference** on a `post` event; the bytes travel separately over a Trystero binary action (`mreq`/`mresp`), modeled on net-fs/Wire, and are cached in a new IndexedDB blob store. Notifications are **derived** (pure function) from the events already ingested into `knownEvents` (replies/likes/reposts targeting my posts + @mentions of me) — no new event kinds, no new network traffic — with only an unread-watermark persisted. The tray icon is app-owned (registered on `show`, badged on new notifications while hidden, removed in `onQuit`). Blocking is a local `blocks.json` list applied as a filter everywhere plus a refuse-their-pushes check in `net.ingest`.

**Tech Stack:** Vanilla ES modules, no build step. Pure logic (`protocol.js`, `notifications.js`) unit-tested with `bun test`; DOM/network/visual verified with committed Playwright harnesses under `scripts/chirp/` + screenshots. Ed25519 signed events (WebCrypto), IndexedDB (`yore-chirp`), Trystero room `yore-feed`.

## Global Constraints

Copied verbatim from the project rules — every task's requirements include these:

- **No cross-app imports.** The app imports only from `js/chirp/*` and the shared `js/` SDK; never from a sibling `js/apps/<other>/*`.
- **Shadow-DOM isolation.** Query body content through `root` (never `win.querySelector`). `style.css` uses bare selectors; mobile overrides as `:host([mobile]) .foo`.
- **SVG `px-*` glyphs only** — never an emoji or a text character (no `←`, `×`, `♥`, `#` as glyphs). If a needed glyph is missing, add it under `img/icons/yore/` and register a `px-` class in `css/icons.css`, then run `python3 scripts/build-icon-manifest.py`.
- **Theme tokens for color** (`rgb(var(--c-fg) / α)`, `rgb(var(--c-accent) / α)`, `--bg-window`); never a hand-rolled palette or per-app dark-mode block.
- **Cursors via vars** — `cursor: var(--cursor-pointer)`, never the bare keyword.
- **Numeric `ts`** via `now().getTime()` from `js/time.js` (a `Date` serializes to a string over Trystero → `NaN`). Never `Date.now()`.
- **Identity is `signingPubkey`** (hex) / `signingPrivateKey` (CryptoKey) — there is **no** `.pubkey` field on `current()`.
- **Every inbound event must pass `verifyEvent`** before it is stored or surfaced.
- **NEVER `git add -A` / `git commit -a`** — stage explicit paths.
- **All four CI gates green before PR:** `bun run lint && bun run format:check && bun run typecheck && bun test`.
- **Tray icons are app-owned:** stop/remove them in `onQuit()`, not `hide()`.
- **Same branch as Phase 1/2** (`worktree-chirp-phase1`, worktree at `/home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1`) — one growing PR (#256). Run all commands from inside the worktree.
- Playwright harness env: `CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell`, launch with `--no-sandbox`, navigate with `?user=<name>&mocknet=1`.

---

## File Structure

**New files:**
- `js/chirp/media.js` — downscale/recompress an image to a `Blob` + content hash (DOM: canvas/createImageBitmap). Plus a bun-testable `hashBlob`.
- `js/chirp/media.test.js` — bun test for `hashBlob` determinism.
- `js/chirp/notifications.js` — pure derivation of "events targeting me" from a flat event list.
- `js/chirp/notifications.test.js` — bun test for the derivation + unread split.
- `scripts/chirp/verify-media.mjs`, `verify-notifications.mjs`, `verify-tray.mjs`, `verify-blocking.mjs` — committed Playwright harnesses.

**Modified files:**
- `js/chirp/protocol.js` — recursive nested-safe `canonicalize`; document `media` on `post`.
- `js/chirp/protocol.test.js` — nested-object id stability + media round-trip.
- `js/chirp/store.js` — `media` blob store (v2) + `meta` store (v3) with last-read watermark.
- `js/chirp/net.js` — `post(text, media)`; `requestMedia`/`mreq`/`mresp`; blocklist gate in `ingest`.
- `js/chirp/lists.js` — `blocks.json` (get/is/add/remove + `TOPIC_BLOCKS_CHANGED`).
- `js/apps/chirp/index.js` — attach-image composer, media render+fetch, Notifications tab/view, tray icon, Block button + filters.
- `js/apps/chirp/template.html` — attach button + preview; Notifications tab + view.
- `js/apps/chirp/style.css` — media, notification rows, attach button, block button.

---

## Task 1: Nested-safe canonicalization + `media` field on `post`

**Why first:** `media` is the first *nested* object in an event body. The current `canonicalize` uses a JSON **array replacer** (`Object.keys(signed).sort()`), which filters keys at every nesting level — so the inner `{hash,mime,w,h}` would be stripped from the signed/hashed body, silently corrupting `id` and `sig`. This must be fixed (and re-tested) before any media work. Chirp is unreleased, so changing the hash is free (no compat).

**Files:**
- Modify: `js/chirp/protocol.js`
- Test: `js/chirp/protocol.test.js`

**Interfaces:**
- Consumes: nothing new.
- Produces: `canonicalize(event)` — now recursively key-sorted at every depth, `undefined` values dropped; same signature. `makeEvent` / `eventId` / `verifyEvent` unchanged in signature. A `post` event MAY carry `media: { hash: string, mime: string, w: number, h: number }`.

- [ ] **Step 1: Write the failing test** — append to `js/chirp/protocol.test.js`:

```js
import { test, expect } from "bun:test";
import { canonicalize, makeEvent, verifyEvent, EVENT_KINDS } from "./protocol.js";

// A nested object's inner keys must survive canonicalization (regression:
// the old array-replacer stripped them, corrupting id/sig for media posts).
test("canonicalize preserves nested object fields, key-sorted at every depth", () => {
  const a = canonicalize({ kind: "post", media: { w: 10, mime: "image/jpeg", h: 20, hash: "ab" }, ts: 1 });
  const b = canonicalize({ ts: 1, media: { hash: "ab", h: 20, w: 10, mime: "image/jpeg" }, kind: "post" });
  expect(a).toBe(b); // order-independent
  expect(a).toContain('"hash":"ab"');
  expect(a).toContain('"w":10');
});

test("a media post signs and verifies (nested ref is covered by the signature)", async () => {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const hex = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: hex, ts: 123, text: "pic", media: { hash: "deadbeef", mime: "image/jpeg", w: 800, h: 600 } },
    kp.privateKey,
  );
  expect(await verifyEvent(ev)).toBe(true);
  // Tampering with a nested media field must break verification.
  const tampered = { ...ev, media: { ...ev.media, hash: "00000000" } };
  expect(await verifyEvent(tampered)).toBe(false);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1 && bun test js/chirp/protocol.test.js`
Expected: the new tests FAIL — the media-post `verifyEvent` returns `false` (inner keys stripped at sign time vs. verify time mismatch) or the canonicalize equality assertion fails.

- [ ] **Step 3: Replace `canonicalize` with a recursive key-sorter** in `js/chirp/protocol.js`. Replace the existing `canonicalize` function (lines ~22–29) with:

```js
// Deterministic JSON: object keys sorted at EVERY depth, `undefined`
// dropped, arrays preserved in order. Unlike a JSON array-replacer (which
// filters nested keys too), this keeps nested objects like `media` intact.
function canonicalJSON(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  if (value && typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJSON(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

// Canonical JSON over the SIGNED fields (everything but `sig`).
export function canonicalize(event) {
  const signed = {};
  for (const k of Object.keys(event)) {
    if (k === "sig") continue;
    signed[k] = event[k];
  }
  return canonicalJSON(signed);
}
```

(`eventId` already calls `canonicalize({ ...event, id: undefined })`; the new `undefined`-drop handles that identically. Leave `eventId`, `makeEvent`, `verifyEvent` unchanged.)

- [ ] **Step 4: Document the `media` field** — update the `EVENT_KINDS` comment block in `protocol.js` so the `post` kind notes the optional ref. Change the header comment near `EVENT_KINDS` to add:

```js
// kind "post" body: { text, replyTo?, media? }
//   media?: { hash, mime, w, h } — an attached image. The bytes are NOT in
//   the event (Trystero size limits); only this content-addressed reference
//   is signed. Recipients fetch bytes via net.requestMedia(author, hash).
export const EVENT_KINDS = { POST: "post", REPOST: "repost", LIKE: "like" };
```

- [ ] **Step 5: Run the full protocol suite**

Run: `cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1 && bun test js/chirp/protocol.test.js`
Expected: PASS (new + all existing Phase 1/2 protocol tests; the existing flat-event ids change value but their round-trip/stability assertions still hold).

- [ ] **Step 6: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/chirp/protocol.js js/chirp/protocol.test.js
git commit -m "feat(chirp): nested-safe canonicalization + media post ref"
```

---

## Task 2: Media store + binary transfer over the wire

**Files:**
- Modify: `js/chirp/store.js`
- Modify: `js/chirp/net.js`
- Create: `js/chirp/media.js`
- Create: `js/chirp/media.test.js`
- Create: `scripts/chirp/verify-media.mjs`

**Interfaces:**
- Consumes: `store` from Task 0/Phase 1; `publish`/`actions` in net.js.
- Produces:
  - `store.putMedia(hash, { blob, mime, w, h })` / `store.getMedia(hash) → {blob,mime,w,h}|null` / `store.hasMedia(hash) → boolean`.
  - `media.prepareImage(fileOrBlob, maxDim=1600) → { blob, mime, w, h, hash }` (downscaled, recompressed, content-hashed).
  - `media.hashBlob(blob) → Promise<string>` (sha-256 hex; bun-testable).
  - `net.post(text, media?)` — `media` is the `{hash,mime,w,h}` ref (already stored locally by the caller).
  - `net.requestMedia(pubkey, hash) → Promise<{blob,mime,w,h}|null>` — fetches + caches bytes from the author's host; resolves `null` on timeout.

- [ ] **Step 1: Write the failing bun test** — `js/chirp/media.test.js`:

```js
import { test, expect } from "bun:test";
import { hashBlob } from "./media.js";

test("hashBlob is a stable sha-256 hex of the bytes", async () => {
  const a = new Blob([new Uint8Array([1, 2, 3, 4])]);
  const b = new Blob([new Uint8Array([1, 2, 3, 4])]);
  const c = new Blob([new Uint8Array([1, 2, 3, 5])]);
  const ha = await hashBlob(a);
  expect(ha).toMatch(/^[0-9a-f]{64}$/);
  expect(await hashBlob(b)).toBe(ha); // same bytes → same hash
  expect(await hashBlob(c)).not.toBe(ha); // different bytes → different hash
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1 && bun test js/chirp/media.test.js`
Expected: FAIL — `Cannot find module './media.js'`.

- [ ] **Step 3: Create `js/chirp/media.js`**:

```js
// js/chirp/media.js
// Image preparation for Chirp posts: downscale + recompress to a bounded
// JPEG, and content-hash the result. The hash is the media's identity (the
// `media.hash` ref on a post event); bytes are stored/served separately.
//
// `hashBlob` is a pure leaf (crypto.subtle + Blob only) → bun-testable.
// `prepareImage` needs createImageBitmap + canvas, so it runs in the browser
// and is exercised via Playwright, not bun.

import { bytesToHex } from "../identity.js";

export async function hashBlob(blob) {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(new Uint8Array(digest));
}

// Downscale so the longest edge is <= maxDim, re-encode as JPEG q0.85,
// and hash the encoded bytes. Returns the ref fields + the blob to store.
export async function prepareImage(fileOrBlob, maxDim = 1600) {
  const bitmap = await createImageBitmap(fileOrBlob);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const mime = "image/jpeg";
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.85));
  if (!blob) throw new Error("image encode failed");
  const hash = await hashBlob(blob);
  return { blob, mime, w, h, hash };
}
```

- [ ] **Step 4: Run the bun test to confirm it passes**

Run: `cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1 && bun test js/chirp/media.test.js`
Expected: PASS.

- [ ] **Step 5: Add the media blob store to `js/chirp/store.js`.** Bump the version and store list, and append the accessors. Change the header constants:

```js
const DB_NAME = "yore-chirp";
const DB_VERSION = 2;
const STORES = ["mine", "seen", "media"];
```

Append at the end of the file:

```js
// Media blobs, keyed by content hash. Served on `mreq`; cached on receipt.
export async function putMedia(hash, rec) {
  await tx("media", "readwrite", (os) => os.put(rec, hash));
}

export async function getMedia(hash) {
  return (await tx("media", "readonly", (os) => os.get(hash))) || null;
}

export async function hasMedia(hash) {
  return (await getMedia(hash)) != null;
}
```

(The `onupgradeneeded` loop already creates any store in `STORES` that's missing, so bumping `DB_VERSION` to 2 migrates existing DBs by adding `media`.)

- [ ] **Step 6: Wire media into `js/chirp/net.js`.** Add the import (extend the existing `./store.js` import):

```js
import { putSeen, putMyEvent, getMyEventsSince, getMedia, putMedia } from "./store.js";
```

Add a pending-fetch map near the other module state (after `const pendingReq = ...`):

```js
const pendingMedia = new Map(); // hash -> { resolve }
```

In `setupActions`, add two binary actions alongside the others (after `const [sendPush, recvPush] = ...`):

```js
const [sendMreq, recvMreq] = r.makeAction("mreq");
const [sendMresp, recvMresp] = r.makeAction("mresp");

recvMreq(async (payload, peerId) => {
  const hash = payload && payload.hash;
  if (typeof hash !== "string") return;
  const rec = await getMedia(hash);
  if (!rec || !rec.blob) return; // we don't have it; stay silent
  const bytes = new Uint8Array(await rec.blob.arrayBuffer());
  sendMresp(bytes, peerId, { hash, mime: rec.mime, w: rec.w, h: rec.h });
});

recvMresp(async (data, _peerId, meta) => {
  noteActivity();
  const m = meta || {};
  if (typeof m.hash !== "string") return;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const blob = new Blob([bytes], { type: m.mime || "image/jpeg" });
  // Integrity: the bytes must hash to the ref the post committed to.
  const got = await hashBlobBytes(blob);
  if (got !== m.hash) return; // reject mismatched / forged media
  const rec = { blob, mime: m.mime || "image/jpeg", w: m.w, h: m.h };
  await putMedia(m.hash, rec);
  const pend = pendingMedia.get(m.hash);
  if (pend) {
    pend.resolve(rec);
    pendingMedia.delete(m.hash);
  }
});
```

Return the two senders from `setupActions` (extend the return object):

```js
  return { sendEvt, sendHello, sendFreq, sendFresp, sendPush, sendMreq, sendMresp };
```

Add a tiny local hash helper near the top of net.js (after imports) so net doesn't import media.js's DOM module:

```js
import { bytesToHex } from "../identity.js";

async function hashBlobBytes(blob) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return bytesToHex(new Uint8Array(digest));
}
```

Extend `post` to carry the media ref:

```js
export async function post(text, media) {
  const c = current();
  const fields = { kind: EVENT_KINDS.POST, author: c.signingPubkey, ts: now().getTime(), text };
  if (media) fields.media = media;
  const event = await makeEvent(fields, c.signingPrivateKey);
  return publish(event, mentionTargets(text));
}
```

Add the fetch API at the end of net.js:

```js
// Fetch an image's bytes from its author's host (or any peer that has it
// cached and answers). Resolves the cached record, or null on timeout.
export async function requestMedia(pubkey, hash) {
  const have = await getMedia(hash);
  if (have && have.blob) return have;
  if (!actions) return null;
  const peerId = pubkeyToPeer.get(pubkey);
  if (!peerId) return null;
  const done = new Promise((resolve) => pendingMedia.set(hash, { resolve }));
  actions.sendMreq({ hash }, peerId);
  const rec = await Promise.race([
    done,
    new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
  ]);
  pendingMedia.delete(hash);
  return rec;
}
```

Also clear `pendingMedia` in `stop()` (add `pendingMedia.clear();` next to `pendingReq.clear();`).

- [ ] **Step 7: Write the Playwright verify harness** — `scripts/chirp/verify-media.mjs`. Model it on the existing `scripts/chirp/verify-net.mjs` (single-page, drives the modules via `page.evaluate`, fails on `#bsod`/pageerror). It must:
  1. Boot `?user=Mediatest&mocknet=1`, fail on any `pageerror` or `#bsod`.
  2. In `page.evaluate`: import `/js/chirp/media.js`, build a small canvas, `canvas.toBlob` → call `prepareImage(blob, 64)`, assert the result has a 64-hex `hash`, `w<=64`, `h<=64`, `mime==="image/jpeg"`.
  3. Import `/js/chirp/store.js`, `putMedia(hash, {blob,mime,w,h})`, assert `hasMedia(hash) === true` and `getMedia(hash).blob instanceof Blob`.
  4. Print `MEDIA OK` and exit 0; throw → exit non-zero on any assertion failure.

```js
// scripts/chirp/verify-media.mjs — run with:
//   CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell \
//   node scripts/chirp/verify-media.mjs <port>
import { chromium } from "playwright";

const port = process.argv[2] || "8099";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Mediatest&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

const result = await page.evaluate(async () => {
  const media = await import("/js/chirp/media.js");
  const store = await import("/js/chirp/store.js");
  const cnv = document.createElement("canvas");
  cnv.width = 200;
  cnv.height = 120;
  const ctx = cnv.getContext("2d");
  ctx.fillStyle = "#3a7";
  ctx.fillRect(0, 0, 200, 120);
  const src = await new Promise((r) => cnv.toBlob(r, "image/png"));
  const prepared = await media.prepareImage(src, 64);
  await store.putMedia(prepared.hash, {
    blob: prepared.blob,
    mime: prepared.mime,
    w: prepared.w,
    h: prepared.h,
  });
  const got = await store.getMedia(prepared.hash);
  return {
    hash: prepared.hash,
    w: prepared.w,
    h: prepared.h,
    mime: prepared.mime,
    has: await store.hasMedia(prepared.hash),
    isBlob: got && got.blob instanceof Blob,
  };
});

if (!/^[0-9a-f]{64}$/.test(result.hash)) throw new Error("bad hash: " + result.hash);
if (result.w > 64 || result.h > 64) throw new Error("not downscaled: " + JSON.stringify(result));
if (result.mime !== "image/jpeg") throw new Error("bad mime: " + result.mime);
if (!result.has || !result.isBlob) throw new Error("store round-trip failed");
console.log("MEDIA OK", JSON.stringify(result));
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
```

- [ ] **Step 8: Run the harness**

Run (from the worktree, with a no-store dev server already up on the chosen port):
```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
python3 dev-server.py 8099 &  # if not already running
CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell node scripts/chirp/verify-media.mjs 8099
```
Expected: prints `MEDIA OK {…}` and exits 0.

- [ ] **Step 9: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/chirp/media.js js/chirp/media.test.js js/chirp/store.js js/chirp/net.js scripts/chirp/verify-media.mjs
git commit -m "feat(chirp): image prepare/hash, media blob store, binary fetch transport"
```

---

## Task 3: Compose-with-image + render + fetch-on-demand (UI)

**Files:**
- Modify: `js/apps/chirp/template.html`
- Modify: `js/apps/chirp/style.css`
- Modify: `js/apps/chirp/index.js`
- Create: `scripts/chirp/verify-media-ui.mjs`

**Interfaces:**
- Consumes: `media.prepareImage`, `store.putMedia/hasMedia/getMedia`, `net.post(text, media)`, `net.requestMedia`.
- Produces: a composer that attaches one downscaled image; post rows that render `event.media` as an `<img>`, fetching bytes on demand if not cached.

- [ ] **Step 1: Add the attach control + preview to the composer in `template.html`.** Replace the `.chirp-compose-row` block (lines ~11–14) with:

```html
        <div class="chirp-media-preview" hidden>
          <img class="chirp-media-thumb" alt="attached image" />
          <button class="chirp-media-remove" data-tooltip="Remove image">
            <span class="px-icon px-close"></span>
          </button>
        </div>
        <div class="chirp-compose-row">
          <div class="chirp-compose-tools">
            <button class="chirp-attach-btn" data-tooltip="Attach image">
              <span class="px-icon px-image"></span>
            </button>
            <input class="chirp-attach-input" type="file" accept="image/*" hidden />
          </div>
          <span class="chirp-charcount">280</span>
          <button class="chirp-post-btn" disabled>Chirp</button>
        </div>
```

(Verify `px-image` and `px-close` exist in `css/icons.css` — both are standard pixelarticons already used elsewhere. If `px-image` is absent, use `px-camera`; confirm by grepping `css/icons.css` before wiring.)

- [ ] **Step 2: Add styles to `style.css`** (append):

```css
.chirp-compose-tools { display: flex; align-items: center; gap: 6px; }
.chirp-attach-btn, .chirp-media-remove {
  display: inline-flex; align-items: center; justify-content: center;
  background: none; border: none; padding: 2px; cursor: var(--cursor-pointer);
  color: rgb(var(--c-fg) / 0.6);
}
.chirp-attach-btn:hover, .chirp-media-remove:hover { color: rgb(var(--c-accent) / 1); }
.chirp-attach-btn .px-icon, .chirp-media-remove .px-icon { width: 18px; height: 18px; }
.chirp-media-preview { position: relative; margin: 4px 0; display: inline-block; }
.chirp-media-thumb { max-width: 120px; max-height: 120px; border: 1px solid rgb(var(--c-fg) / 0.2); display: block; }
.chirp-media-remove {
  position: absolute; top: 2px; right: 2px; background: rgb(var(--bg-window-rgb, 0 0 0) / 0.6);
}
.chirp-media-remove .px-icon { width: 14px; height: 14px; }
.chirp-post-media {
  max-width: 100%; max-height: 320px; margin-top: 6px; border-radius: 4px;
  border: 1px solid rgb(var(--c-fg) / 0.15); display: block; cursor: var(--cursor-zoom-in);
}
```

- [ ] **Step 3: Add imports + composer wiring in `index.js`.** Extend the net.js import to add `requestMedia`, and add the media + store imports:

```js
import {
  start as netStart,
  stop as netStop,
  post as netPost,
  backfillFrom as netBackfillFrom,
  like as netLike,
  reply as netReply,
  repost as netRepost,
  resolveMention,
  getRoster,
  requestMedia as netRequestMedia,
} from "../../chirp/net.js";
import { prepareImage } from "../../chirp/media.js";
import { getSeen, putMedia, hasMedia, getMedia } from "../../chirp/store.js";
```

(Replace the existing `import { getSeen } from "../../chirp/store.js";` line with the extended one.)

- [ ] **Step 4: Track the pending attachment + wire the composer.** Add a closure var near the other `create()` state (after `const cleanups = [];`):

```js
  let pendingMedia = null; // { blob, mime, w, h, hash } staged for the next post
```

Rewrite `wireComposer(r)` to handle attach/preview/remove and pass media to `netPost`:

```js
  function wireComposer(r) {
    const ta = r.querySelector(".chirp-compose-text");
    const btn = r.querySelector(".chirp-post-btn");
    const count = r.querySelector(".chirp-charcount");
    const attachBtn = r.querySelector(".chirp-attach-btn");
    const attachInput = r.querySelector(".chirp-attach-input");
    const preview = r.querySelector(".chirp-media-preview");
    const thumb = r.querySelector(".chirp-media-thumb");
    const removeBtn = r.querySelector(".chirp-media-remove");

    function syncPostEnabled() {
      btn.disabled = ta.value.trim().length === 0 && !pendingMedia;
    }
    function clearAttachment() {
      if (thumb.src) URL.revokeObjectURL(thumb.src);
      pendingMedia = null;
      thumb.removeAttribute("src");
      preview.hidden = true;
      attachInput.value = "";
      syncPostEnabled();
    }

    ta.addEventListener("input", () => {
      count.textContent = String(280 - ta.value.length);
      syncPostEnabled();
    });
    cleanups.push(attachAutocomplete(ta));

    attachBtn.addEventListener("click", () => attachInput.click());
    attachInput.addEventListener("change", async () => {
      const file = attachInput.files && attachInput.files[0];
      if (!file) return;
      try {
        const prepared = await prepareImage(file, 1600);
        await putMedia(prepared.hash, {
          blob: prepared.blob,
          mime: prepared.mime,
          w: prepared.w,
          h: prepared.h,
        });
        pendingMedia = { hash: prepared.hash, mime: prepared.mime, w: prepared.w, h: prepared.h };
        if (thumb.src) URL.revokeObjectURL(thumb.src);
        thumb.src = URL.createObjectURL(prepared.blob);
        preview.hidden = false;
        syncPostEnabled();
      } catch (e) {
        console.error("[Chirp] image attach failed", e);
      }
    });
    removeBtn.addEventListener("click", clearAttachment);

    btn.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text && !pendingMedia) return;
      btn.disabled = true;
      try {
        await netPost(text, pendingMedia || undefined);
        ta.value = "";
        count.textContent = "280";
        clearAttachment();
      } catch (e) {
        console.error("[Chirp] post failed", e);
        syncPostEnabled();
      }
    });
  }
```

- [ ] **Step 5: Render attached media in a post.** Add a helper inside `create()` (near `renderPost`):

```js
  // Append an <img> for a post's media ref, fetching bytes on demand.
  async function attachMediaImg(container, event) {
    if (!event.media || !event.media.hash) return;
    const img = document.createElement("img");
    img.className = "chirp-post-media";
    img.alt = "attached image";
    container.appendChild(img);
    let rec = (await hasMedia(event.media.hash)) ? await getMedia(event.media.hash) : null;
    if (!rec) rec = await netRequestMedia(event.author, event.media.hash);
    if (!rec || !rec.blob) {
      img.remove();
      return;
    }
    const url = URL.createObjectURL(rec.blob);
    img.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
    img.src = url;
  }
```

In `renderPost`, in the **non-repost** branch (right after `el.append(head, text);`), add:

```js
      if (event.media) attachMediaImg(el, event);
```

- [ ] **Step 6: Write the Playwright verify harness** — `scripts/chirp/verify-media-ui.mjs`. It should:
  1. Boot `?user=Picposter&mocknet=1`, fail on `pageerror`/`#bsod`.
  2. Open Chirp via the registry: `await import('/js/app-registry.js')` → `openApp('chirp')`; wait for `yore-window[app="chirp"]`.
  3. Stage an image: set the file input by creating a `File` from a canvas blob via `page.evaluate` + `DataTransfer`, OR call the composer path directly — simplest is to drive `prepareImage`+`putMedia`+`netPost` in `page.evaluate` and assert the rendered post contains a `.chirp-post-media` img whose `naturalWidth > 0` after load.
  4. Screenshot the window to `.screenshots/<branch>/chirp-media.png`.
  5. Print `MEDIA UI OK`, exit 0.

```js
// scripts/chirp/verify-media-ui.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Picposter&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(500);

const ok = await page.evaluate(async () => {
  const media = await import("/js/chirp/media.js");
  const store = await import("/js/chirp/store.js");
  const net = await import("/js/chirp/net.js");
  const cnv = document.createElement("canvas");
  cnv.width = 240; cnv.height = 160;
  const ctx = cnv.getContext("2d");
  ctx.fillStyle = "#c47"; ctx.fillRect(0, 0, 240, 160);
  const src = await new Promise((r) => cnv.toBlob(r, "image/png"));
  const prepared = await media.prepareImage(src, 320);
  await store.putMedia(prepared.hash, { blob: prepared.blob, mime: prepared.mime, w: prepared.w, h: prepared.h });
  await net.post("look at this #art", { hash: prepared.hash, mime: prepared.mime, w: prepared.w, h: prepared.h });
  return true;
});
if (!ok) throw new Error("post-with-media failed");

await page.waitForSelector('yore-window[app="chirp"] .chirp-post-media', { timeout: 5000 });
await page.waitForFunction(() => {
  const img = document.querySelector('yore-window[app="chirp"]')?.$root?.querySelector?.(".chirp-post-media")
    || document.querySelector('yore-window[app="chirp"] .chirp-post-media');
  return img && img.complete && img.naturalWidth > 0;
}, { timeout: 5000 });

await page.locator('yore-window[app="chirp"]').screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-media.png" });
console.log("MEDIA UI OK");
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
```

- [ ] **Step 7: Run the harness + eyeball the screenshot**

Run:
```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
mkdir -p .screenshots/worktree-chirp-phase1
CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell node scripts/chirp/verify-media-ui.mjs 8099
```
Expected: `MEDIA UI OK`, and `.screenshots/worktree-chirp-phase1/chirp-media.png` shows the post with its image. **View the PNG** (Read tool) to confirm the image renders, the attach glyph is an SVG (not a character), and layout isn't broken.

- [ ] **Step 8: Write the screenshot sidecar** — `.screenshots/worktree-chirp-phase1/chirp-media.md`:

```md
# Chirp — image attachment

**Shows:** A Chirp post with an attached, downscaled image rendered inline; composer attach (image) glyph.
**Area:** js/apps/chirp/ · js/chirp/media.js
**Used in:** PR #256 · commit <sha8>
**Captured:** 2026-06-21

![Chirp post with an inline attached image](./chirp-media.png)
```

- [ ] **Step 9: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/apps/chirp/template.html js/apps/chirp/style.css js/apps/chirp/index.js scripts/chirp/verify-media-ui.mjs .screenshots/worktree-chirp-phase1/chirp-media.png .screenshots/worktree-chirp-phase1/chirp-media.md
git commit -m "feat(chirp): attach + render inline images in posts"
```

---

## Task 4: Notifications derivation (pure) + unread watermark

**Files:**
- Create: `js/chirp/notifications.js`
- Create: `js/chirp/notifications.test.js`
- Modify: `js/chirp/store.js`

**Interfaces:**
- Consumes: the flat event list (`[...knownEvents.values()]`) + my pubkey + my screen name.
- Produces:
  - `notificationsFor(events, myPubkey, myScreenName) → Notification[]` newest-first, where `Notification = { id, kind: "reply"|"like"|"repost"|"mention", event, targetId }`. Excludes my own actions. `targetId` is the post of mine being acted on (or the mentioning post's id for mentions).
  - `unreadCount(notifications, lastReadTs) → number`.
  - `store.getLastReadTs() → Promise<number>` / `store.setLastReadTs(ts)` (persisted in a `meta` store).

- [ ] **Step 1: Write the failing bun test** — `js/chirp/notifications.test.js`:

```js
import { test, expect } from "bun:test";
import { notificationsFor, unreadCount } from "./notifications.js";

const ME = "a".repeat(64);
const OTHER = "b".repeat(64);

const myPost = { id: "p1", kind: "post", author: ME, ts: 100, text: "hi" };
const theirReply = { id: "r1", kind: "post", author: OTHER, ts: 110, text: "yo", replyTo: "p1" };
const theirLike = { id: "l1", kind: "like", author: OTHER, ts: 120, target: "p1" };
const theirRepost = { id: "x1", kind: "repost", author: OTHER, ts: 130, target: "p1" };
const mention = { id: "m1", kind: "post", author: OTHER, ts: 140, text: "hey @alice nice" };
const myOwnLike = { id: "l2", kind: "like", author: ME, ts: 150, target: "p1" }; // not a notif
const unrelated = { id: "u1", kind: "post", author: OTHER, ts: 160, text: "weather" };

const ALL = [myPost, theirReply, theirLike, theirRepost, mention, myOwnLike, unrelated];

test("derives replies/likes/reposts targeting my posts + @mentions of me, newest first", () => {
  const notifs = notificationsFor(ALL, ME, "Alice");
  const kinds = notifs.map((n) => n.kind);
  expect(kinds).toEqual(["mention", "repost", "like", "reply"]); // ts desc: 140,130,120,110
  // my own like is excluded
  expect(notifs.some((n) => n.event.id === "l2")).toBe(false);
  // unrelated post is excluded
  expect(notifs.some((n) => n.event.id === "u1")).toBe(false);
});

test("unreadCount counts notifications strictly newer than the watermark", () => {
  const notifs = notificationsFor(ALL, ME, "Alice");
  expect(unreadCount(notifs, 0)).toBe(4);
  expect(unreadCount(notifs, 120)).toBe(2); // ts 130, 140
  expect(unreadCount(notifs, 200)).toBe(0);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1 && bun test js/chirp/notifications.test.js`
Expected: FAIL — `Cannot find module './notifications.js'`.

- [ ] **Step 3: Create `js/chirp/notifications.js`**:

```js
// Pure derivation of "events that notify me" from a flat event list. No
// DOM / storage / network → bun-testable. A notification is any inbound
// event (not my own) that targets a post I authored — a reply, like, or
// repost — or a post that @mentions my screen name.

import { parseMentions } from "./protocol.js";

export function notificationsFor(events, myPubkey, myScreenName) {
  const myPostIds = new Set();
  for (const e of events) {
    if (e.author === myPubkey && e.kind === "post") myPostIds.add(e.id);
  }
  const handle = (myScreenName || "").toLowerCase();
  const out = [];
  for (const e of events) {
    if (e.author === myPubkey) continue; // never notify me of my own actions
    if (e.kind === "post" && e.replyTo && myPostIds.has(e.replyTo)) {
      out.push({ id: e.id, kind: "reply", event: e, targetId: e.replyTo });
    } else if (e.kind === "like" && myPostIds.has(e.target)) {
      out.push({ id: e.id, kind: "like", event: e, targetId: e.target });
    } else if (e.kind === "repost" && myPostIds.has(e.target)) {
      out.push({ id: e.id, kind: "repost", event: e, targetId: e.target });
    } else if (e.kind === "post" && handle && parseMentions(e.text || "").includes(handle)) {
      out.push({ id: e.id, kind: "mention", event: e, targetId: e.id });
    }
  }
  return out.sort((a, b) => b.event.ts - a.event.ts);
}

export function unreadCount(notifications, lastReadTs) {
  let n = 0;
  for (const x of notifications) if (x.event.ts > lastReadTs) n++;
  return n;
}
```

- [ ] **Step 4: Add the watermark store to `js/chirp/store.js`.** Bump version + store list:

```js
const DB_NAME = "yore-chirp";
const DB_VERSION = 3;
const STORES = ["mine", "seen", "media", "meta"];
```

Append:

```js
// Small key/value meta (e.g. the notifications last-read watermark).
export async function getLastReadTs() {
  const v = await tx("meta", "readonly", (os) => os.get("notifLastRead"));
  return typeof v === "number" ? v : 0;
}

export async function setLastReadTs(ts) {
  await tx("meta", "readwrite", (os) => os.put(ts, "notifLastRead"));
}
```

- [ ] **Step 5: Run both bun suites**

Run: `cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1 && bun test js/chirp/notifications.test.js js/chirp/protocol.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/chirp/notifications.js js/chirp/notifications.test.js js/chirp/store.js
git commit -m "feat(chirp): notification derivation + unread watermark store"
```

---

## Task 5: Notifications tab + view (UI)

**Files:**
- Modify: `js/apps/chirp/template.html`
- Modify: `js/apps/chirp/style.css`
- Modify: `js/apps/chirp/index.js`
- Create: `scripts/chirp/verify-notifications.mjs`

**Interfaces:**
- Consumes: `notificationsFor`, `unreadCount`, `store.getLastReadTs/setLastReadTs`.
- Produces: a Notifications tab that lists reply/like/repost/mention notifications, marks them read (advances the watermark) when viewed, and reflects unread count. The unread signal also drives the tray (Task 6) via a shared `recomputeUnread()` helper.

- [ ] **Step 1: Add the Notifications tab + view to `template.html`.** Add a tab between Following and Profile:

```html
      <yore-tab value="following">Following</yore-tab>
      <yore-tab value="notifications">Notifications</yore-tab>
      <yore-tab value="profile">Profile</yore-tab>
```

Add the view (after the `following` view block, before `profile`):

```html
    <div class="chirp-view" data-view="notifications" hidden>
      <div class="chirp-feed" data-feed="notifications"></div>
      <yore-empty data-overlay hidden>No notifications yet.</yore-empty>
    </div>
```

- [ ] **Step 2: Add notification-row styles to `style.css`** (append):

```css
.chirp-notif {
  padding: 8px; border-bottom: 1px solid rgb(var(--c-fg) / 0.1);
  display: flex; gap: 8px; align-items: flex-start; cursor: var(--cursor-pointer);
}
.chirp-notif.is-unread { background: rgb(var(--c-accent) / 0.08); }
.chirp-notif-glyph .px-icon { width: 16px; height: 16px; color: rgb(var(--c-accent) / 1); }
.chirp-notif-body { flex: 1; min-width: 0; }
.chirp-notif-line { word-break: break-word; }
.chirp-notif-actor { font-weight: bold; }
.chirp-notif-time { opacity: 0.55; margin-left: 6px; }
.chirp-notif-snippet { opacity: 0.7; white-space: pre-wrap; word-break: break-word; }
```

- [ ] **Step 3: Add imports + render logic to `index.js`.** Extend imports:

```js
import { notificationsFor, unreadCount } from "../../chirp/notifications.js";
import { getSeen, putMedia, hasMedia, getMedia, getLastReadTs, setLastReadTs } from "../../chirp/store.js";
```

(Replace the Task-3 `getSeen, putMedia, …` import line with this extended one.)

Add closure state (near other state):

```js
  let lastReadTs = 0; // notifications watermark (loaded on start)
  let unread = 0; // current unread notification count
```

Add the notification glyph + line helpers and the render function inside `create()`:

```js
  const NOTIF_GLYPH = { reply: "px-message", like: "px-heart", repost: "px-repeat", mention: "px-at" };
  const NOTIF_VERB = { reply: "replied to you", like: "liked your post", repost: "reposted you", mention: "mentioned you" };

  function myNotifications() {
    const me = current();
    if (!me) return [];
    return notificationsFor([...knownEvents.values()], me.signingPubkey, me.screenName || "");
  }

  function renderNotif(n) {
    const row = document.createElement("div");
    row.className = "chirp-notif";
    if (n.event.ts > lastReadTs) row.classList.add("is-unread");
    const g = document.createElement("div");
    g.className = "chirp-notif-glyph";
    const gi = document.createElement("span");
    gi.className = "px-icon " + (NOTIF_GLYPH[n.kind] || "px-bell");
    g.appendChild(gi);
    const body = document.createElement("div");
    body.className = "chirp-notif-body";
    const line = document.createElement("div");
    line.className = "chirp-notif-line";
    const actor = document.createElement("span");
    actor.className = "chirp-notif-actor";
    actor.textContent = nameForAuthor(n.event.author) || shortPubkey(n.event.author);
    const verb = document.createElement("span");
    verb.textContent = " " + (NOTIF_VERB[n.kind] || "");
    const time = document.createElement("span");
    time.className = "chirp-notif-time";
    time.textContent = relTime(n.event.ts);
    line.append(actor, verb, time);
    body.append(line);
    if (n.event.text) {
      const snip = document.createElement("div");
      snip.className = "chirp-notif-snippet";
      snip.textContent = n.event.text.length > 140 ? n.event.text.slice(0, 140) + "…" : n.event.text;
      body.append(snip);
    }
    row.append(g, body);
    // Click → open the thread of the targeted post (or the mention itself).
    row.addEventListener("click", () => {
      const target = knownEvents.get(n.targetId) || n.event;
      openThread(target);
    });
    return row;
  }

  function renderNotifications() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="notifications"]');
    if (!feed) return;
    const notifs = myNotifications();
    feed.textContent = "";
    for (const n of notifs) feed.append(renderNotif(n));
    const empty = root.querySelector('.chirp-view[data-view="notifications"] yore-empty');
    if (empty) empty.hidden = notifs.length > 0;
  }

  // Recompute unread and update the tray badge (Task 6 supplies setTrayAttention).
  function recomputeUnread() {
    unread = unreadCount(myNotifications(), lastReadTs);
    setTrayAttention(unread > 0);
  }

  function markNotificationsRead() {
    lastReadTs = now().getTime();
    setLastReadTs(lastReadTs);
    unread = 0;
    setTrayAttention(false);
    // Drop the unread highlight on currently-rendered rows.
    if (root) {
      for (const r of root.querySelectorAll(".chirp-notif.is-unread")) r.classList.remove("is-unread");
    }
  }
```

Add a **no-op stub** for the tray hook so Task 5 stands alone (Task 6 replaces it):

```js
  // Replaced in Task 6 with the real tray badge toggle.
  function setTrayAttention(_on) {}
```

- [ ] **Step 4: Hook notifications into `onEvent`, tab routing, and startup.** In `onEvent`, after the existing kind branches but before `updateStatus();`, add:

```js
    // Any inbound event may change my notifications/unread.
    if (root && !root.querySelector('.chirp-view[data-view="notifications"]').hidden) {
      renderNotifications();
    }
    recomputeUnread();
```

In `wireTabs`, extend the `tab-change` handler so selecting Notifications renders + marks read:

```js
      if (value === "notifications") {
        renderNotifications();
        markNotificationsRead();
      }
      if (value === "profile") {
        const me = current();
        if (me) openProfile(me.signingPubkey, me.screenName || "");
      }
```

In `startNetwork`, after `await refreshFollows();`, load the watermark and compute initial unread:

```js
    lastReadTs = await getLastReadTs();
    recomputeUnread();
```

- [ ] **Step 5: Write the Playwright verify harness** — `scripts/chirp/verify-notifications.mjs`. It should:
  1. Boot `?user=Notifme&mocknet=1`, fail on `pageerror`/`#bsod`, open Chirp.
  2. In `page.evaluate`: import `protocol.js` + `net.js` internals — simulate an inbound notification by crafting a **foreign-authored** signed event that replies to one of my posts. Simplest deterministic path: (a) `net.post("my original")` to get my post into `knownEvents`; read its id from the app; (b) generate a throwaway Ed25519 keypair in-page, `makeEvent` a `like`/`reply` whose `target`/`replyTo` is my post id, author = the throwaway pubkey; (c) feed it through the app's `onEvent` by calling the net `ingest` path — since there's no second peer, inject via `import('/js/chirp/store.js').putSeen(ev)` + dispatch through the live `onEvent` by re-opening, OR expose it by calling the app instance. **Recommended:** drive the app's own `onEvent` indirectly: call `reg.loadAppModule('chirp')` to get the instance is not enough (onEvent is private). Instead, verify the *derivation + UI* directly: put the crafted events into the page, then in-page import `/js/chirp/notifications.js` and assert `notificationsFor([...], myPk, myName)` returns the expected rows; AND assert the rendered Notifications tab shows ≥1 `.chirp-notif` after clicking the tab. (Use whichever injection the implementer finds cleanest; the assertions below are the contract.)
  3. Click the Notifications tab; assert ≥1 `.chirp-notif` row renders and the unread highlight clears after marking read.
  4. Screenshot to `.screenshots/worktree-chirp-phase1/chirp-notifications.png`.
  5. Print `NOTIFICATIONS OK`, exit 0.

Concretely (injection via a crafted signed event + the store + a manual `onEvent` re-render):

```js
// scripts/chirp/verify-notifications.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Notifme&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(400);

// Post one of MY posts, then craft a foreign reply + like targeting it and
// push them through the store + the running app's onEvent via the `evt`
// loopback path. Easiest deterministic injection: call net.post for mine,
// then simulate inbound by writing to seen and re-hydrating the feed.
const counts = await page.evaluate(async () => {
  const net = await import("/js/chirp/net.js");
  const proto = await import("/js/chirp/protocol.js");
  const store = await import("/js/chirp/store.js");
  const id = await import("/js/identity.js");
  const me = (await id.loadOrCreate());
  const mine = await net.post("original post for notifs");
  // throwaway author
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const them = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
  const reply = await proto.makeEvent({ kind: "post", author: them, ts: Date.now(), text: "nice!", replyTo: mine.id }, kp.privateKey);
  const likeEv = await proto.makeEvent({ kind: "like", author: them, ts: Date.now() + 1, target: mine.id }, kp.privateKey);
  // Verify the derivation directly.
  const notifs = await import("/js/chirp/notifications.js");
  const events = [mine, reply, likeEv];
  const derived = notifs.notificationsFor(events, me.signingPubkey, me.screenName || "");
  // Persist so a re-open would render them, and resolve.
  await store.putSeen(reply);
  await store.putSeen(likeEv);
  return { derived: derived.length, kinds: derived.map((n) => n.kind) };
});
if (counts.derived < 2) throw new Error("derivation wrong: " + JSON.stringify(counts));

// Re-open so the app hydrates the crafted events from `seen`, then view the tab.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  reg.killApp("chirp");
});
await page.waitForTimeout(300);
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(500);
await page.locator('yore-window[app="chirp"] yore-tab[value="notifications"]').click();
await page.waitForSelector('yore-window[app="chirp"] .chirp-notif', { timeout: 5000 });
const rows = await page.locator('yore-window[app="chirp"] .chirp-notif').count();
if (rows < 2) throw new Error("expected >=2 notification rows, got " + rows);

await page.locator('yore-window[app="chirp"]').screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-notifications.png" });
console.log("NOTIFICATIONS OK", rows);
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
```

(Note: this harness uses `Date.now()` only inside the *test injection*, which is allowed — the rule bans it in app/library code, not in a throwaway test fixture. App code uses `now().getTime()`.)

- [ ] **Step 6: Run the harness + view the screenshot**

Run:
```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell node scripts/chirp/verify-notifications.mjs 8099
```
Expected: `NOTIFICATIONS OK 2` (or more). **View the PNG** — confirm rows show actor + verb + SVG glyphs (heart / message / repeat / at), unread tint present before marking read.

- [ ] **Step 7: Sidecar** — `.screenshots/worktree-chirp-phase1/chirp-notifications.md` (same template as Task 3, **Shows:** the Notifications tab with reply/like rows; **Area:** js/apps/chirp/ · js/chirp/notifications.js).

- [ ] **Step 8: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/apps/chirp/template.html js/apps/chirp/style.css js/apps/chirp/index.js scripts/chirp/verify-notifications.mjs .screenshots/worktree-chirp-phase1/chirp-notifications.png .screenshots/worktree-chirp-phase1/chirp-notifications.md
git commit -m "feat(chirp): Notifications tab (replies, likes, reposts, mentions)"
```

---

## Task 6: App-owned tray icon

**Files:**
- Modify: `js/apps/chirp/index.js`
- Create: `scripts/chirp/verify-tray.mjs`

**Interfaces:**
- Consumes: `js/taskbar/tray.js` (`add`/`update`/`remove`/`has`), the `recomputeUnread`/`setTrayAttention` hooks from Task 5.
- Produces: a Chirp tray icon registered on `show`, badged (`attention`) when unread > 0 while the window is hidden/backgrounded, cleared when Notifications are read; clicking it shows Chirp on the Notifications tab. Removed in `onQuit`.

- [ ] **Step 1: Import the tray API** in `index.js`:

```js
import * as tray from "../../taskbar/tray.js";
```

- [ ] **Step 2: Replace the Task-5 stub `setTrayAttention` with the real implementation** and add registration helpers inside `create()`:

```js
  const TRAY_ID = "chirp";

  function ensureTray() {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Chirp",
      icon: "px-bird",
      onClick: () => openFromTray(),
    });
  }

  function setTrayAttention(on) {
    if (!tray.has(TRAY_ID)) return;
    // Only badge while the window isn't the active foreground view — if the
    // user is looking at Chirp, there's nothing to alert.
    const w = getSingletonWindow(APP_ID);
    const visible = !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    tray.update(TRAY_ID, { attention: on && !visible });
  }

  async function openFromTray() {
    await instance.show();
    const tabs = root && root.querySelector("yore-tabs.chirp-tabs");
    if (tabs) tabs.value = "notifications";
    if (root) {
      for (const v of root.querySelectorAll(".chirp-view")) {
        v.hidden = v.getAttribute("data-view") !== "notifications";
      }
    }
    renderNotifications();
    markNotificationsRead();
  }
```

(`openFromTray` references `instance` — see Step 4. `setTrayAttention` now also re-checks visibility, so an inbound event while Chirp is foreground won't badge.)

- [ ] **Step 3: Register the tray icon on `show`.** In the returned `show()` method, after `showWindowGroup(w)`, add `ensureTray();`:

```js
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
      ensureTray();
      await startNetwork();
    },
```

- [ ] **Step 4: Give the returned object a stable reference** so `openFromTray` can call `show()`. Replace `return { … }` at the bottom of `create()` with a named `instance`:

```js
  const instance = {
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
      ensureTray();
      await startNetwork();
    },
    hide() {
      const w = getSingletonWindow(APP_ID);
      if (w) hideWindowGroup(w);
    },
    isVisible() {
      const w = getSingletonWindow(APP_ID);
      return !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    },
    async openUrl(url) {
      const m = /[?&]pk=([0-9a-fA-F]{64})/.exec(url || "");
      await this.show();
      if (m) await openProfile(m[1], "");
    },
    onQuit() {
      tray.remove(TRAY_ID);
      if (replyAutoCleanup) {
        replyAutoCleanup();
        replyAutoCleanup = null;
      }
      destroyPopover();
      for (const fn of cleanups) {
        try {
          fn();
        } catch {}
      }
      cleanups.length = 0;
      netStop();
      netStarted = false;
      knownEvents.clear();
      backfilled.clear();
      followSet = new Set();
      followsRef = [];
      rosterRef = [];
      profilePubkey = null;
      threadPostId = null;
      threadReturnTab = "firehose";
      hashtagReturnTab = "firehose";
      lastReadTs = 0;
      unread = 0;
      win = null;
      root = null;
    },
  };
  return instance;
```

(The key change vs. Phase 2: `tray.remove(TRAY_ID)` is **first** in `onQuit`, and the object is named so `openFromTray` can re-`show()`.)

- [ ] **Step 5: Write the Playwright verify harness** — `scripts/chirp/verify-tray.mjs`:
  1. Boot `?user=Traytest&mocknet=1`, fail on `pageerror`/`#bsod`, open Chirp → assert a `yore-tray-icon[data-id="chirp"]` exists in the taskbar.
  2. Hide the window (`reg.loadAppModule('chirp')` → `.hide()` or click the titlebar collapse); in `page.evaluate` craft + persist an inbound like targeting my post and call the app's unread recompute path (simplest: re-open is heavy — instead assert the tray badge toggling API directly by importing tray.js and calling `tray.update('chirp', {attention:true})`, then assert the icon gets the `attention` attribute). The contract to verify: **the icon exists, carries `px-bird`, and shows `attention` when set; clicking it removes attention.**
  3. Click the tray icon; assert the Chirp window is shown on the Notifications tab and the `attention` attribute is gone.
  4. Quit via `reg.quitApp('chirp')`; assert the tray icon is removed.
  5. Screenshot the taskbar tray (badged state) to `.screenshots/worktree-chirp-phase1/chirp-tray.png`.
  6. Print `TRAY OK`, exit 0.

```js
// scripts/chirp/verify-tray.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Traytest&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('yore-tray-icon[data-id="chirp"]', { timeout: 5000 });

// Badge it (simulating an inbound notification while hidden), screenshot.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  const chirp = await reg.loadAppModule("chirp");
  chirp.hide();
  const tray = await import("/js/taskbar/tray.js");
  tray.update("chirp", { attention: true });
});
await page.waitForSelector('yore-tray-icon[data-id="chirp"][attention]', { timeout: 3000 });
await page.locator("yore-tray").screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-tray.png" });

// Click the tray icon → window shows on Notifications, attention cleared.
await page.locator('yore-tray-icon[data-id="chirp"]').click();
await page.waitForSelector('yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(300);
const onNotifTab = await page.evaluate(() => {
  const w = document.querySelector('yore-window[app="chirp"]');
  const v = w?.$root?.querySelector('.chirp-view[data-view="notifications"]');
  return v && !v.hidden;
});
if (!onNotifTab) throw new Error("tray click did not open Notifications tab");
if (await page.$('yore-tray-icon[data-id="chirp"][attention]')) throw new Error("attention not cleared after view");

// Quit removes the icon.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  reg.quitApp("chirp");
});
await page.waitForTimeout(400);
if (await page.$('yore-tray-icon[data-id="chirp"]')) throw new Error("tray icon survived quit");
console.log("TRAY OK");
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
```

- [ ] **Step 6: Run the harness + view the screenshot**

Run:
```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell node scripts/chirp/verify-tray.mjs 8099
```
Expected: `TRAY OK`. **View the PNG** — confirm the tray shows the bird glyph with the red attention dot.

- [ ] **Step 7: Sidecar** — `.screenshots/worktree-chirp-phase1/chirp-tray.md` (**Shows:** the Chirp bird tray icon with an unread attention dot; **Area:** js/apps/chirp/ · js/taskbar/tray.js).

- [ ] **Step 8: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/apps/chirp/index.js scripts/chirp/verify-tray.mjs .screenshots/worktree-chirp-phase1/chirp-tray.png .screenshots/worktree-chirp-phase1/chirp-tray.md
git commit -m "feat(chirp): app-owned tray icon with unread badge"
```

---

## Task 7: Blocking — list, net refusal, profile button, view filters

**Files:**
- Modify: `js/chirp/lists.js`
- Modify: `js/chirp/net.js`
- Modify: `js/apps/chirp/index.js`
- Modify: `js/apps/chirp/style.css`
- Create: `scripts/chirp/verify-blocking.mjs`

**Interfaces:**
- Consumes: `lists` (mirrors the follow API), `net.ingest`, all app feed renderers.
- Produces:
  - `lists.getBlocks() → [{pubkey,screenName}]`, `lists.isBlocked(pubkey) → boolean`, `lists.block(pubkey, screenName)`, `lists.unblock(pubkey)`, `lists.TOPIC_BLOCKS_CHANGED`.
  - `net.ingest` drops events (broadcast *and* pushed) from blocked authors after `verifyEvent`.
  - A Block/Unblock button on the profile header; a cached `blockSet` filters Firehose, Following, Profile, Hashtag, and Notifications.

- [ ] **Step 1: Add the blocklist to `js/chirp/lists.js`.** Append (mirrors the follows API, separate file + topic):

```js
export const BLOCKS_PATH = "/Home/Library/Chirp/blocks.json";
export const TOPIC_BLOCKS_CHANGED = "yore.chirp.blocks-changed";

export async function getBlocks() {
  try {
    const blob = await readBlob(BLOCKS_PATH);
    const arr = JSON.parse(await blob.text());
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveBlocks(list) {
  await ensureDir();
  const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
  await write(BLOCKS_PATH, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: "blocks.json",
  });
  busEmit(TOPIC_BLOCKS_CHANGED, null);
}

export async function isBlocked(pubkey) {
  return (await getBlocks()).some((b) => b.pubkey === pubkey);
}

export async function block(pubkey, screenName) {
  const list = await getBlocks();
  if (list.some((b) => b.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await saveBlocks(list);
}

export async function unblock(pubkey) {
  const prev = await getBlocks();
  const list = prev.filter((b) => b.pubkey !== pubkey);
  if (list.length === prev.length) return;
  await saveBlocks(list);
}
```

- [ ] **Step 2: Enforce the blocklist in `js/chirp/net.js`.** Add imports:

```js
import { getBlocks, TOPIC_BLOCKS_CHANGED } from "./lists.js";
import { on as busOn } from "../bus.js";
```

Add a cached block set + loader near module state:

```js
let blockSet = new Set();
async function refreshBlocks() {
  blockSet = new Set((await getBlocks()).map((b) => b.pubkey));
}
```

In `start()`, after `await loadOrCreate();`, prime the cache and subscribe to changes:

```js
  await refreshBlocks();
  busOn(TOPIC_BLOCKS_CHANGED, () => refreshBlocks());
```

In `ingest`, refuse blocked authors **after** signature verification:

```js
async function ingest(event) {
  if (!(await verifyEvent(event))) return;
  if (blockSet.has(event.author)) return; // refuse-their-pushes (and broadcasts)
  noteActivity();
  await putSeen(event);
  handlers.onEvent?.(event);
}
```

(The `recvFresp` backfill loop also stores events — add the same guard there: inside its `for` loop, after `verifyEvent`, `if (blockSet.has(ev.author)) continue;`.)

- [ ] **Step 3: Add a Block button to the profile header + cache the block set in `index.js`.** Extend the lists import:

```js
import {
  getFollows,
  isFollowing,
  follow as doFollow,
  unfollow as doUnfollow,
  TOPIC_FOLLOWS_CHANGED,
  getBlocks,
  isBlocked,
  block as doBlock,
  unblock as doUnblock,
  TOPIC_BLOCKS_CHANGED,
} from "../../chirp/lists.js";
```

Add closure state:

```js
  let blockSet = new Set(); // pubkeys I block (cached for filtering)
```

Add a refresh + bus hook. In `setup` (where `TOPIC_FOLLOWS_CHANGED` is subscribed), add a blocks subscription:

```js
        const offBlocks = busOn(TOPIC_BLOCKS_CHANGED, () => refreshBlocks());
        cleanups.push(offBlocks);
```

Add the refresh function (near `refreshFollows`):

```js
  async function refreshBlocks() {
    blockSet = new Set((await getBlocks()).map((b) => b.pubkey));
    // Re-render every view so blocked authors disappear immediately.
    rebuildFirehose();
    rebuildFollowing();
    if (profilePubkey) await openProfile(profilePubkey, "");
    renderNotifications();
    recomputeUnread();
  }
```

Call it in `startNetwork` after `await refreshFollows();`:

```js
    await refreshBlocks();
```

In `renderProfileHeader`, add the Block/Unblock button next to Follow (inside the `if (!isMe)` block, after the follow button append):

```js
      const blockBtn = document.createElement("button");
      const blocked = await isBlocked(pubkey);
      blockBtn.className = "chirp-block-btn";
      blockBtn.textContent = blocked ? "Unblock" : "Block";
      blockBtn.addEventListener("click", async () => {
        if (await isBlocked(pubkey)) await doUnblock(pubkey);
        else await doBlock(pubkey, name);
      });
      box.append(blockBtn);
```

- [ ] **Step 4: Filter blocked authors out of every view.** Add a `rebuildFirehose()` (the firehose currently only ever prepends; add a full rebuild for block changes) and apply `blockSet` filtering in the render paths:

```js
  function rebuildFirehose() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="firehose"]');
    if (!feed) return;
    feed.textContent = "";
    const items = [...knownEvents.values()]
      .filter((e) => !blockSet.has(e.author))
      .filter((e) => (e.kind === "post" && !e.replyTo) || e.kind === "repost")
      .sort((a, b) => b.ts - a.ts);
    for (const ev of items) feed.append(renderPost(ev, nameForAuthor(ev.author)));
  }
```

Add the `blockSet` guard at the top of `onEvent` (right after the dedupe check), so blocked authors never enter the feeds in the first place — but still allow the event into `knownEvents` so unblocking can re-render it:

```js
  function onEvent(event) {
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    if (blockSet.has(event.author)) {
      updateStatus();
      return; // cached but not surfaced
    }
    // …existing kind branches…
```

Apply the same `.filter((e) => !blockSet.has(e.author))` to:
- `rebuildFollowing` (add the filter to its `seen` chain),
- `openProfile`'s `posts` chain,
- `openHashtag`'s `posts` chain,
- `myNotifications()` — wrap the return: `return notificationsFor(...).filter((n) => !blockSet.has(n.event.author));`.

- [ ] **Step 5: Add the block-button style to `style.css`** (append):

```css
.chirp-block-btn { cursor: var(--cursor-pointer); margin-left: 6px; }
```

- [ ] **Step 6: Write the Playwright verify harness** — `scripts/chirp/verify-blocking.mjs`:
  1. Boot `?user=Blocker&mocknet=1`, fail on `pageerror`/`#bsod`, open Chirp.
  2. In `page.evaluate`: craft a foreign-authored signed post, route it through the app (persist to `seen` + re-open OR call onEvent path); assert it renders in the Firehose.
  3. Block that author via `lists.block(pubkey, name)`; assert (after the `TOPIC_BLOCKS_CHANGED` re-render) the post is **gone** from the Firehose.
  4. Assert `net.ingest` refusal: in-page import `lists.js`, confirm `isBlocked(pubkey) === true`; craft a second post from the same author and verify it does **not** appear (the block filter drops it).
  5. Unblock; assert the author's posts reappear.
  6. Screenshot before/after block to `.screenshots/worktree-chirp-phase1/chirp-blocking.png` (use one screenshot of the profile showing the Unblock button is acceptable).
  7. Print `BLOCKING OK`, exit 0.

```js
// scripts/chirp/verify-blocking.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Blocker&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(400);

// Craft + persist a foreign post, re-open so it hydrates into the firehose.
const them = await page.evaluate(async () => {
  const proto = await import("/js/chirp/protocol.js");
  const store = await import("/js/chirp/store.js");
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pk = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ev = await proto.makeEvent({ kind: "post", author: pk, ts: Date.now(), text: "spam from blockee" }, kp.privateKey);
  await store.putSeen(ev);
  return pk;
});
await page.evaluate(async () => { (await import("/js/app-registry.js")).killApp("chirp"); });
await page.waitForTimeout(250);
await page.evaluate(async () => { await (await import("/js/app-registry.js")).openApp("chirp"); });
await page.waitForSelector('yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post', { timeout: 5000 });
const before = await page.locator('yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post').count();
if (before < 1) throw new Error("foreign post not in firehose before block");

// Block them; the firehose should drop their post.
await page.evaluate(async (pk) => {
  const lists = await import("/js/chirp/lists.js");
  await lists.block(pk, "Blockee");
}, them);
await page.waitForTimeout(500);
const after = await page.locator('yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post').count();
if (after >= before) throw new Error(`block did not hide post (before=${before} after=${after})`);
const stillBlocked = await page.evaluate(async (pk) => (await import("/js/chirp/lists.js")).isBlocked(pk), them);
if (!stillBlocked) throw new Error("isBlocked false after block");

await page.locator('yore-window[app="chirp"]').screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-blocking.png" });

// Unblock → posts reappear.
await page.evaluate(async (pk) => { await (await import("/js/chirp/lists.js")).unblock(pk); }, them);
await page.waitForTimeout(500);
const restored = await page.locator('yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post').count();
if (restored < before) throw new Error(`unblock did not restore (before=${before} restored=${restored})`);
console.log("BLOCKING OK", JSON.stringify({ before, after, restored }));
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
```

- [ ] **Step 7: Run the harness + view the screenshot**

Run:
```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell node scripts/chirp/verify-blocking.mjs 8099
```
Expected: `BLOCKING OK {...}`. **View the PNG.**

- [ ] **Step 8: Sidecar** — `.screenshots/worktree-chirp-phase1/chirp-blocking.md` (**Shows:** Firehose with a blocked author's post hidden; **Area:** js/apps/chirp/ · js/chirp/lists.js).

- [ ] **Step 9: Commit**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
git add js/chirp/lists.js js/chirp/net.js js/apps/chirp/index.js js/apps/chirp/style.css scripts/chirp/verify-blocking.mjs .screenshots/worktree-chirp-phase1/chirp-blocking.png .screenshots/worktree-chirp-phase1/chirp-blocking.md
git commit -m "feat(chirp): blocking — mute + refuse-pushes across all views"
```

---

## Final integration (after all tasks)

- [ ] **Run all four CI gates from the worktree:**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
bun run lint && bun run format:check && bun run typecheck && bun test
```
Expected: all green (oxlint 0 warnings, oxfmt clean, tsc clean, all bun tests pass — Phase 1/2/3). `bun run format` / `bun run lint:fix` auto-fix the mechanical gates if red.

- [ ] **Re-run every Chirp verify harness once more** against a fresh dev server (Phase 1+2+3) to confirm nothing regressed:

```bash
for s in store net launch firehose following scheme interactions interactions-ui threads repost mentions hashtags media media-ui notifications tray blocking; do
  CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell node scripts/chirp/verify-$s.mjs 8099 || echo "FAILED: $s"
done
```

- [ ] **Whole-branch final review** per subagent-driven-development (Opus reviewer over the full Phase-3 diff) — pay special attention to: the canonicalize change not breaking any Phase 1/2 event handling; tray icon lifecycle (registered on show, removed in onQuit, no leak across quit→relaunch); media object-URL revocation; block filter applied to **all** views including Notifications; no `Date.now()` / `.pubkey` / emoji-glyph regressions.

- [ ] **Update the PR body** (#256) with a Phase 3 section + inline `blob/<full-sha>/…?raw=true` screenshots (media, notifications, tray, blocking), pinned to the post-commit SHA. Surface the four screenshots to Eric via `SendUserFile`.

---

## Self-Review (completed during planning)

**Spec coverage** (design §6–§9):
- §6 composer attach image → Task 3. Post-row image render → Task 3. Notifications tab → Task 5. ✓
- §6 image downscale ~1600px → Task 2 (`prepareImage(file, 1600)`). ✓
- §3 media transfer (ref-only event, `mediaReq`/`mediaResp`, cache) → Task 2 (`mreq`/`mresp`, `requestMedia`, integrity-checked). ✓
- §4 media field signed → Task 1 (nested-safe canonicalize) + Task 2. ✓
- §7 tray icon badges/click/app-owned/removed in onQuit → Task 6. ✓
- §8 blocking: blocks.json, filter everywhere, reject pushes after verify → Task 7. ✓
- §9 relays / search → explicitly out of scope (future), not planned. ✓

**Type consistency:** `media` ref shape `{hash,mime,w,h}` is identical across `prepareImage` return, `putMedia` record, the event field, and `mresp` metadata. `setTrayAttention` stub (Task 5) → real (Task 6). `recomputeUnread`/`renderNotifications` defined Task 5, consumed Task 6/7. `blockSet` named the same in net.js and index.js (separate scopes). `rebuildFirehose`/`rebuildFollowing` referenced by `refreshBlocks` are defined (rebuildFollowing exists in Phase 2; rebuildFirehose added Task 7 Step 4).

**Placeholder scan:** every code step carries full code; harness steps spell out the assertions. The Task-5/6 harness injection notes offer the implementer latitude but pin the *assertions* (the contract), which is acceptable for a Playwright integration probe.

**Known follow-ups (not blockers, noted for the reviewer):** media is images-only (video deferred §9); notifications/hashtags remain local-scope (no relay §9); block is client-side mute by design (§8 honest constraint).
