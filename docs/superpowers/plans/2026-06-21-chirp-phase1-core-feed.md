# Chirp Phase 1 — Core Feed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a working P2P microblog — post a signed note, see a live global Firehose, filter to a Following feed, view profiles, follow/unfollow, with durable local storage and one-shot backfill on reconnect.

**Architecture:** A new windowed app `js/apps/chirp/` backed by a hoisted service `js/chirp/` that owns a dedicated Trystero room `yore-feed`. Posts are Ed25519-signed events keyed by pubkey. Live tier: broadcast signed events into `yore-feed` (push, no polling). Durable tier: each peer stores its own events in IndexedDB and serves them on a targeted `feedReq`/`feedResp` for backfill. Mirrors the independent-service pattern of `js/net-web/`, `js/net-fs/`, `js/buzz/` (same Trystero singleton, separate room).

**Tech Stack:** Vanilla ES modules, no build step. Trystero (`room.makeAction`), WebCrypto Ed25519 (via `js/identity.js`), IndexedDB, VFS (`js/vfs/index.js`), shadow-DOM yore-window (`js/app-mount.js`), `yore-tabs`. `bun test` for pure logic; Playwright (headless Chromium `--no-sandbox`) for DOM; PR preview deploy for true multi-peer.

**Spec:** `docs/superpowers/specs/2026-06-21-chirp-design.md` (this plan covers §2 spine, §3 networking minus media, §4 `post` kind only, §5 storage minus media/blocks, §6 Firehose/Following/Profile tabs only, §11 testing). Replies/likes/reposts/mentions/hashtags (Phase 2) and media/notifications/tray/blocking (Phase 3) are **out of scope here** and get their own plans.

## Global Constraints

- **No build step.** Vanilla ES modules served as static files. Relative import/asset paths only (previews are served from a subpath).
- **No remote dependencies / no CDN.** Everything third-party is vendored. Do not add a CDN `<script>`/`import()`/font.
- **No cross-app imports.** `js/apps/chirp/*` must not import from `js/apps/<other>/*`. Shared code lives in `js/chirp/`. Cross-app handoff (open a profile from elsewhere) goes through `loadAppModule`/scheme dispatch, never `import()`.
- **Shadow-DOM isolation is mandatory.** App styles via `mountWindow({ styles: [importCss(import.meta.url, './style.css')] })`; query body through the content `root`, never `win.querySelector`. Bare selectors in `style.css`; `:host([mobile])` for mobile.
- **UI primitives only.** SVG `px-*` glyphs (never emoji/text glyphs); `alertDialog`/`confirmDialog`/`promptDialog` (never `window.*`); `tooltip()` (never `title=`); `yore-tabs`, `yore-statusbar`, `yore-toolbar`; theme tokens for color (never hand-rolled palette / dark-mode block); `cursor: var(--cursor-*)` (never bare keywords); `.is-selected` for selection; VT323 inherited (don't re-declare).
- **Factory pattern.** App exports `create()` returning `{ show, hide, isVisible, onQuit }`. No module-level mutable state — closure-local only. Network/timers/subscriptions torn down in `onQuit`.
- **Network entry.** `await ensureOnline()` then `getTrystero().joinRoom(...)`. Never roll your own probe/retry/TURN. Trystero action names must fit 12 bytes.
- **Time.** Use `now()` from `js/time.js`, never `Date.now()`, in any logic tests need to control. (IndexedDB internal `ts` capture may use `Date.now()` as net-web does, but event `ts` for posts uses `now()`.)
- **Naming.** Network-visible identifiers use `cb`, not `codebutler`. Room is `yore-feed`.
- **CI gates (all four must pass before PR):** `bun run lint` (oxlint, zero warnings) · `bun run format:check` (oxfmt) · `bun run typecheck` (`bunx tsc -p jsconfig.json`) · `bun test`.

---

## File Structure

```
js/chirp/
  protocol.js        PURE: event kinds, makeEvent/canonicalize/eventId,
                     signEvent/verifyEvent. bun-tested. No DOM/storage at import.
  protocol.test.js   bun test for protocol.js
  store.js           IndexedDB (DB yore-chirp): own events + bounded seen-cache.
  lists.js           follows.json read/write via VFS + isFollowing/toggleFollow.
  net.js             join yore-feed, broadcast, onEvent, roster (presence),
                     feedReq/feedResp, eventPush. Reuses identity + buzz crypto.
js/apps/chirp/
  manifest.js        registry manifest (label, kind, category, icon, module).
  index.js           factory create(): mounts singleton window, wires tabs,
                     composer, feeds, profile; subscribes to net; tears down.
  template.html      window body markup (tabs, composer, feed lists, profile).
  style.css          shadow-scoped styles (bare selectors, :host([mobile])).
img/icons/yore/
  chirp.svg          bird glyph (drawn for this app)
css/icons.css        + .px-chirp class
js/app-registry.js   + import + registry entry (modify)
```

**Module responsibilities (one job each):**
- `protocol.js` — the wire/identity contract: turn fields into a signed, content-addressed event and verify one. Pure so it is the one bun-tested unit.
- `store.js` — durability: persist my events; cache events I've seen so feeds survive reload and render offline. Bounded.
- `lists.js` — who I follow (private, VFS file).
- `net.js` — everything that touches the `yore-feed` room: live broadcast in/out, presence roster, backfill request/response, targeted push. The only module that imports Trystero.
- `index.js` — the app: DOM, tab routing, composer submit, render, and lifecycle. Imports the four service modules; owns no protocol/transport logic itself.

---

### Task 1: Pure event protocol (`js/chirp/protocol.js`)

The one fully bun-testable unit. A Chirp event is a signed, content-addressed envelope. Phase 1 only needs `kind: "post"`.

**Files:**
- Create: `js/chirp/protocol.js`
- Test: `js/chirp/protocol.test.js`

**Interfaces:**
- Consumes: `bytesToHex`, `hexToBytes` from `js/identity.js`; WebCrypto `crypto.subtle` (Ed25519).
- Produces:
  - `EVENT_KINDS = { POST: "post" }`
  - `ROOM = "yore-feed"`, `APP_ID = "yore-chirp"`, `PROTOCOL_VERSION = 1`
  - `canonicalize(event): string` — JSON with sorted keys over the signed fields only (excludes `sig`).
  - `async eventId(event): string` — SHA-256 hex of `canonicalize(event)`.
  - `async makeEvent({ kind, author, ts, ...body }, signingPrivateKey): Promise<event>` — returns `{ v, id, kind, author, ts, sig, ...body }`.
  - `async verifyEvent(event): Promise<boolean>` — recompute id + verify `sig` against `event.author`.

- [ ] **Step 1: Write the failing test**

```js
// js/chirp/protocol.test.js
import { test, expect } from "bun:test";
import { makeEvent, verifyEvent, eventId, canonicalize, EVENT_KINDS } from "./protocol.js";

// Generate a throwaway Ed25519 keypair + its raw-hex public key.
async function makeKeypair() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubHex = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
  return { kp, pubHex };
}

test("canonicalize is stable regardless of key order and excludes sig", () => {
  const a = canonicalize({ kind: "post", author: "aa", ts: 5, text: "hi", sig: "ZZZ", id: "x" });
  const b = canonicalize({ id: "x", text: "hi", ts: 5, author: "aa", kind: "post", sig: "QQQ" });
  expect(a).toBe(b);
  expect(a).not.toContain("ZZZ");
  expect(a).not.toContain("QQQ");
});

test("makeEvent produces a verifiable, content-addressed post", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1000, text: "hello chirp" },
    kp.privateKey,
  );
  expect(ev.kind).toBe("post");
  expect(ev.text).toBe("hello chirp");
  expect(ev.id).toBe(await eventId(ev));
  expect(await verifyEvent(ev)).toBe(true);
});

test("tampering with text fails verification", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1000, text: "hello" },
    kp.privateKey,
  );
  const forged = { ...ev, text: "goodbye" };
  expect(await verifyEvent(forged)).toBe(false);
});

test("a wrong author pubkey fails verification", async () => {
  const { kp, pubHex } = await makeKeypair();
  const other = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1, text: "x" },
    kp.privateKey,
  );
  const lyingAuthor = { ...ev, author: other.pubHex };
  expect(await verifyEvent(lyingAuthor)).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test js/chirp/protocol.test.js`
Expected: FAIL — `Cannot find module './protocol.js'` (or export not found).

- [ ] **Step 3: Write minimal implementation**

```js
// js/chirp/protocol.js
// Pure event protocol for Chirp — the signed, content-addressed envelope
// every post rides in. Keyed by the author's Ed25519 pubkey (the Nostr
// data model). No DOM, storage, or network imports → bun-testable leaf.
//
// An event's SIGNED fields are everything except `sig`. `id` is the
// SHA-256 of the canonical signed body, so it is stable and tamper-
// evident: change any signed field and both the id check and the
// signature check fail.

import { bytesToHex, hexToBytes } from "../identity.js";

export const ROOM = "yore-feed";
export const APP_ID = "yore-chirp";
export const PROTOCOL_VERSION = 1;

export const EVENT_KINDS = { POST: "post" };

const enc = new TextEncoder();

// Canonical JSON over the SIGNED fields (everything but `sig`), keys
// sorted so signer and verifier hash identical bytes.
export function canonicalize(event) {
  const signed = {};
  for (const k of Object.keys(event)) {
    if (k === "sig") continue;
    signed[k] = event[k];
  }
  return JSON.stringify(signed, Object.keys(signed).sort());
}

export async function eventId(event) {
  const bytes = enc.encode(canonicalize({ ...event, id: undefined }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

// Build a fully-formed event from its fields + the author's signing key.
// `fields` must include kind, author (pubkey hex), ts, and kind-specific
// body (e.g. text). Returns { v, id, kind, author, ts, ...body, sig }.
export async function makeEvent(fields, signingPrivateKey) {
  const base = { v: PROTOCOL_VERSION, ...fields };
  const id = await eventId(base);
  const withId = { ...base, id };
  const sigBytes = await crypto.subtle.sign(
    { name: "Ed25519" },
    signingPrivateKey,
    enc.encode(canonicalize(withId)),
  );
  return { ...withId, sig: bytesToHex(new Uint8Array(sigBytes)) };
}

const verifyKeyCache = new Map();
async function importVerifyKey(pubkeyHex) {
  let key = verifyKeyCache.get(pubkeyHex);
  if (key) return key;
  key = await crypto.subtle.importKey("raw", hexToBytes(pubkeyHex), { name: "Ed25519" }, true, [
    "verify",
  ]);
  verifyKeyCache.set(pubkeyHex, key);
  return key;
}

// True iff `id` matches the canonical body AND `sig` is a valid Ed25519
// signature by `author` over the canonical signed body.
export async function verifyEvent(event) {
  try {
    if (!event || typeof event.sig !== "string" || typeof event.author !== "string") return false;
    if (event.id !== (await eventId(event))) return false;
    const { sig, ...signed } = event;
    const key = await importVerifyKey(event.author);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      hexToBytes(sig),
      enc.encode(canonicalize(signed)),
    );
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test js/chirp/protocol.test.js`
Expected: PASS — 4 tests pass.

- [ ] **Step 5: Typecheck + lint + format the new files**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean (no errors, zero warnings). If format complains, run `bun run format` then re-check.

- [ ] **Step 6: Commit**

```bash
git add js/chirp/protocol.js js/chirp/protocol.test.js
git commit -m "feat(chirp): signed content-addressed event protocol"
```

---

### Task 2: Durable store + seen-cache (`js/chirp/store.js`)

Persists your own events (served on `feedReq`) and a bounded cache of all events you've seen (so feeds survive reload + render offline). IndexedDB → not bun-testable; verified by a Playwright harness in this task.

**Files:**
- Create: `js/chirp/store.js`
- Create (temporary verification harness, committed): `scripts/chirp/verify-store.mjs`

**Interfaces:**
- Consumes: `IndexedDB`. Mirrors `js/net-web/db.js` patterns (don't import it — separate DB).
- Produces:
  - `async putMyEvent(event): Promise<void>` — store one of your own authored events.
  - `async getMyEventsSince(ts): Promise<event[]>` — your events with `ts > ts`, oldest-first (for serving `feedReq`).
  - `async putSeen(event): Promise<void>` — cache a seen event (dedupe by `id`); enforces the cap, evicting oldest by `ts`.
  - `async getSeen({ limit = 200 } = {}): Promise<event[]>` — newest-first cached events.
  - `SEEN_CAP = 1000`

- [ ] **Step 1: Write the implementation**

```js
// js/chirp/store.js
// Chirp's durable storage. Own IndexedDB DB `yore-chirp` with two stores:
//   `mine` — events YOU authored, keyed by event id. Served on feedReq so
//            followers can backfill your timeline.
//   `seen` — a bounded cache of every event you've received (yours +
//            others'), keyed by id, so the Firehose/Following feeds
//            survive reload and render instantly offline. Capped at
//            SEEN_CAP, evicting the oldest by ts when full.
// Independent of the net-web DB; nothing shared.

const DB_NAME = "yore-chirp";
const DB_VERSION = 1;
const STORES = ["mine", "seen"];

export const SEEN_CAP = 1000;

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const os = t.objectStore(store);
        const out = fn(os);
        t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
        t.onerror = () => reject(t.error);
      }),
  );
}

function allValues(store) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const out = [];
        const r = db.transaction(store, "readonly").objectStore(store).openCursor();
        r.onsuccess = () => {
          const c = r.result;
          if (!c) return resolve(out);
          out.push(c.value);
          c.continue();
        };
        r.onerror = () => reject(r.error);
      }),
  );
}

export async function putMyEvent(event) {
  await tx("mine", "readwrite", (os) => os.put(event, event.id));
}

export async function getMyEventsSince(ts) {
  const all = await allValues("mine");
  return all.filter((e) => e.ts > ts).sort((a, b) => a.ts - b.ts);
}

export async function putSeen(event) {
  await tx("seen", "readwrite", (os) => os.put(event, event.id));
  const all = await allValues("seen");
  if (all.length > SEEN_CAP) {
    const oldest = all.sort((a, b) => a.ts - b.ts).slice(0, all.length - SEEN_CAP);
    await tx("seen", "readwrite", (os) => {
      for (const e of oldest) os.delete(e.id);
    });
  }
}

export async function getSeen({ limit = 200 } = {}) {
  const all = await allValues("seen");
  return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
}
```

- [ ] **Step 2: Write the Playwright verification harness**

```js
// scripts/chirp/verify-store.mjs
// Drives store.js in a real browser (IndexedDB) and asserts behavior.
// Run against a no-store dev server: python3 dev-server.py 8099
import { chromium } from "playwright";

const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => console.log("[page]", m.text()));
await page.goto(`http://localhost:${PORT}/?user=Tester`);

const ok = await page.evaluate(async () => {
  const s = await import("/js/chirp/store.js");
  // round-trip mine
  await s.putMyEvent({ id: "a", kind: "post", author: "me", ts: 10, text: "first" });
  await s.putMyEvent({ id: "b", kind: "post", author: "me", ts: 20, text: "second" });
  const since = await s.getMyEventsSince(10);
  if (since.length !== 1 || since[0].id !== "b") throw new Error("getMyEventsSince wrong");
  // seen dedupe + newest-first
  await s.putSeen({ id: "x", author: "u", ts: 1, text: "old" });
  await s.putSeen({ id: "y", author: "u", ts: 2, text: "new" });
  await s.putSeen({ id: "y", author: "u", ts: 2, text: "new" }); // dup id
  const seen = await s.getSeen({ limit: 10 });
  if (seen.length !== 2 || seen[0].id !== "y") throw new Error("getSeen wrong");
  return true;
});
console.log("store verify:", ok ? "PASS" : "FAIL");
await browser.close();
if (!ok) process.exit(1);
```

- [ ] **Step 3: Run the harness to verify behavior**

```bash
python3 dev-server.py 8099 &
SRV=$!
sleep 1
PORT=8099 node scripts/chirp/verify-store.mjs
kill $SRV
```
Expected: `store verify: PASS` (exit 0). (Install Playwright once if needed: `bun add -D playwright && bunx playwright install chromium`.)

- [ ] **Step 4: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add js/chirp/store.js scripts/chirp/verify-store.mjs
git commit -m "feat(chirp): durable event store + bounded seen-cache"
```

---

### Task 3: Follows list (`js/chirp/lists.js`)

Private, local follow list persisted as a VFS file under `/Home`.

**Files:**
- Create: `js/chirp/lists.js`
- Modify: `scripts/chirp/verify-store.mjs` → add a follows round-trip block (reuse the harness).

**Interfaces:**
- Consumes: `js/vfs/index.js` — `stat`, `readBlob`, `write`, `mkdir`.
- Produces:
  - `FOLLOWS_PATH = "/Home/Library/Chirp/follows.json"`
  - `async getFollows(): Promise<Array<{ pubkey, screenName }>>` — `[]` if absent.
  - `async isFollowing(pubkey): Promise<boolean>`
  - `async follow(pubkey, screenName): Promise<void>` — idempotent add.
  - `async unfollow(pubkey): Promise<void>`
  - `TOPIC_FOLLOWS_CHANGED = "yore.chirp.follows-changed"` (bus topic emitted on change)

- [ ] **Step 1: Write the implementation**

```js
// js/chirp/lists.js
// Chirp's private follow list. Stored as a JSON file under /Home (the
// only writable VFS root), NOT broadcast — who you follow is local.
// Emits TOPIC_FOLLOWS_CHANGED on the bus after a successful write so the
// app re-renders the Following filter.

import { stat, readBlob, write, mkdir } from "../vfs/index.js";
import { emit as busEmit } from "../bus.js";

export const FOLLOWS_PATH = "/Home/Library/Chirp/follows.json";
const DIR = "/Home/Library/Chirp";
export const TOPIC_FOLLOWS_CHANGED = "yore.chirp.follows-changed";

async function ensureDir() {
  try {
    await stat(DIR);
  } catch {
    await mkdir(DIR);
  }
}

export async function getFollows() {
  try {
    const blob = await readBlob(FOLLOWS_PATH);
    const text = await blob.text();
    const arr = JSON.parse(text);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function save(list) {
  await ensureDir();
  await write(FOLLOWS_PATH, new Blob([JSON.stringify(list)], { type: "application/json" }));
  busEmit(TOPIC_FOLLOWS_CHANGED, null);
}

export async function isFollowing(pubkey) {
  return (await getFollows()).some((f) => f.pubkey === pubkey);
}

export async function follow(pubkey, screenName) {
  const list = await getFollows();
  if (list.some((f) => f.pubkey === pubkey)) return;
  list.push({ pubkey, screenName: screenName || "" });
  await save(list);
}

export async function unfollow(pubkey) {
  const list = (await getFollows()).filter((f) => f.pubkey !== pubkey);
  await save(list);
}
```

- [ ] **Step 2: Verify the VFS write signature**

Read `js/vfs/index.js` and confirm `write(path, Blob)`, `mkdir(path)`, `readBlob(path)`, `stat(path)` signatures match the calls above. If `write` expects a different payload (e.g. an options object or a record type), adapt the three call sites in `lists.js` accordingly. Expected: signatures match or a one-line adaptation per call.

Run: `grep -nE "export (async )?function (write|mkdir|readBlob|stat)" js/vfs/index.js`

- [ ] **Step 3: Add a follows block to the verification harness**

In `scripts/chirp/verify-store.mjs`, before `await browser.close()`, add:

```js
const okFollows = await page.evaluate(async () => {
  const L = await import("/js/chirp/lists.js");
  await L.follow("pubA", "Alice");
  await L.follow("pubA", "Alice"); // idempotent
  await L.follow("pubB", "Bob");
  if (!(await L.isFollowing("pubA"))) throw new Error("isFollowing A failed");
  await L.unfollow("pubA");
  const f = await L.getFollows();
  if (f.length !== 1 || f[0].pubkey !== "pubB") throw new Error("follows wrong");
  return true;
});
console.log("lists verify:", okFollows ? "PASS" : "FAIL");
if (!okFollows) process.exit(1);
```

- [ ] **Step 4: Run the harness**

```bash
python3 dev-server.py 8099 &
SRV=$!
sleep 1
PORT=8099 node scripts/chirp/verify-store.mjs
kill $SRV
```
Expected: `store verify: PASS` and `lists verify: PASS`.

- [ ] **Step 5: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add js/chirp/lists.js scripts/chirp/verify-store.mjs
git commit -m "feat(chirp): private follow list (VFS-backed)"
```

---

### Task 4: Network service (`js/chirp/net.js`)

Owns the `yore-feed` Trystero room: broadcast events live, receive+verify+cache them, maintain a presence roster, serve/issue backfill, and push targeted events. Only this module imports Trystero. True multi-peer is exercised on the PR preview (Task 8 / final verify); this task verifies single-peer wiring (join, self-broadcast loopback to `onEvent`, roster self-entry) via Playwright.

**Files:**
- Create: `js/chirp/net.js`

**Interfaces:**
- Consumes: `ensureOnline`, `getTrystero`, `noteActivity` from `js/network/index.js`; `loadOrCreate`, `current` from `js/identity.js`; `sign`/`verify` are NOT reused (Chirp signs whole events via `protocol.js`); `makeEvent`, `verifyEvent`, `ROOM`, `APP_ID` from `./protocol.js`; `putSeen`, `getMyEventsSince`, `putMyEvent` from `./store.js`.
- Produces:
  - `async start({ onEvent, onRoster }): Promise<void>` — ensureOnline, join `yore-feed`, register actions, broadcast presence. `onEvent(event)` fires for every verified inbound event (and self loopback on post). `onRoster(rosterArray)` fires on roster change. Idempotent.
  - `async stop(): Promise<void>` — leave room, clear timers/handlers.
  - `async post(text): Promise<event>` — build a signed `post` event (author = my pubkey, ts = `now()`), `putMyEvent`, `putSeen`, broadcast it, loopback to `onEvent`, return it.
  - `async backfillFrom(pubkey, sinceTs): Promise<number>` — send `feedReq` to that pubkey's peer, await `feedResp`, verify+`putSeen` each, fire `onEvent`; returns count stored.
  - `getRoster(): Array<{ peerId, pubkey, screenName }>`
  - `MY_PUBKEY()` helper → `current().pubkey`.

- [ ] **Step 1: Write the implementation**

```js
// js/chirp/net.js
// Chirp's networking. Joins the dedicated `yore-feed` Trystero room and is
// the only Chirp module that touches Trystero.
//
// Live tier: `post()` broadcasts a signed event; peers receive it on the
// `evt` action, verify + cache it, and surface it via onEvent — the
// Firehose updates with no polling.
// Durable tier: presence (`hello`) builds a roster of reachable authors;
// `feedReq`/`feedResp` let a follower backfill a peer's timeline on
// reconnect. `eventPush` (used by later phases for replies/mentions) is
// wired here too.
//
// Action names must fit Trystero's 12-byte limit: evt, hello, freq, fresp, push.

import { ensureOnline, getTrystero, noteActivity } from "../network/index.js";
import { loadOrCreate, current } from "../identity.js";
import { makeEvent, verifyEvent, ROOM, APP_ID, EVENT_KINDS } from "./protocol.js";
import { now } from "../time.js";
import { putSeen, putMyEvent, getMyEventsSince } from "./store.js";

let room = null;
let actions = null;
let started = false;
let handlers = { onEvent: null, onRoster: null };
const roster = new Map(); // peerId -> { peerId, pubkey, screenName }
const pubkeyToPeer = new Map(); // pubkey -> peerId
const pendingReq = new Map(); // reqId -> { resolve, events: [] }

export function MY_PUBKEY() {
  const c = current();
  return c ? c.pubkey : null;
}

export function getRoster() {
  return [...roster.values()];
}

export async function start({ onEvent, onRoster } = {}) {
  handlers = { onEvent, onRoster };
  if (started) return;
  await ensureOnline();
  await loadOrCreate();
  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM);
  actions = setupActions(room);
  started = true;
  broadcastHello();
  room.onPeerJoin(() => broadcastHello());
}

export async function stop() {
  if (room) {
    try {
      room.leave();
    } catch {}
  }
  room = null;
  actions = null;
  started = false;
  roster.clear();
  pubkeyToPeer.clear();
  pendingReq.clear();
}

function setupActions(r) {
  const [sendEvt, recvEvt] = r.makeAction("evt");
  const [sendHello, recvHello] = r.makeAction("hello");
  const [sendFreq, recvFreq] = r.makeAction("freq");
  const [sendFresp, recvFresp] = r.makeAction("fresp");
  const [sendPush, recvPush] = r.makeAction("push");

  recvEvt(async (event, peerId) => {
    noteActivity();
    await ingest(event);
  });

  recvHello((hello, peerId) => {
    if (!hello || typeof hello.pubkey !== "string") return;
    const rec = { peerId, pubkey: hello.pubkey, screenName: hello.screenName || "" };
    roster.set(peerId, rec);
    pubkeyToPeer.set(hello.pubkey, peerId);
    handlers.onRoster?.(getRoster());
  });

  recvFreq(async ({ reqId, sinceTs } = {}, peerId) => {
    const events = await getMyEventsSince(typeof sinceTs === "number" ? sinceTs : 0);
    sendFresp({ reqId, events }, peerId);
  });

  recvFresp(async ({ reqId, events } = {}) => {
    const pend = pendingReq.get(reqId);
    if (!pend) return;
    for (const ev of events || []) {
      if (await verifyEvent(ev)) {
        await putSeen(ev);
        handlers.onEvent?.(ev);
        pend.events.push(ev);
      }
    }
    pend.resolve(pend.events.length);
    pendingReq.delete(reqId);
  });

  recvPush(async (event) => {
    await ingest(event); // later phases: replies/mentions targeted at us
  });

  return { sendEvt, sendHello, sendFreq, sendPush };
}

async function ingest(event) {
  if (!(await verifyEvent(event))) return;
  await putSeen(event);
  handlers.onEvent?.(event);
}

function broadcastHello() {
  if (!actions) return;
  const c = current();
  actions.sendHello({ pubkey: c?.pubkey, screenName: c?.screenName || "" });
}

export async function post(text) {
  const c = current();
  const event = await makeEvent(
    { kind: EVENT_KINDS.POST, author: c.pubkey, ts: now(), text },
    c.signingPrivateKey,
  );
  await putMyEvent(event);
  await putSeen(event);
  actions?.sendEvt(event);
  handlers.onEvent?.(event); // loopback so my own post shows immediately
  return event;
}

export async function backfillFrom(pubkey, sinceTs) {
  if (!actions) return 0;
  const peerId = pubkeyToPeer.get(pubkey);
  if (!peerId) return 0;
  const reqId = Math.random().toString(36).slice(2, 10);
  const done = new Promise((resolve) => pendingReq.set(reqId, { resolve, events: [] }));
  actions.sendFreq({ reqId, sinceTs: sinceTs || 0 }, peerId);
  const result = await Promise.race([
    done,
    new Promise((resolve) => setTimeout(() => resolve(0), 8000)),
  ]);
  pendingReq.delete(reqId);
  return result;
}
```

- [ ] **Step 2: Confirm identity exposes `signingPrivateKey` and `pubkey`**

Run: `grep -nE "pubkey|signingPrivateKey|return \{" js/identity.js | head`
Expected: `current()` returns an object including `pubkey` (hex) and `signingPrivateKey` (a CryptoKey). If the field name differs (e.g. `signing.privateKey`), fix the two references in `net.js` (`c.signingPrivateKey`). Do NOT guess — match the real shape.

- [ ] **Step 3: Single-peer wiring check via Playwright**

Add `scripts/chirp/verify-net.mjs`:

```js
// scripts/chirp/verify-net.mjs — single-peer wiring: start, post, loopback.
import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => console.log("[page]", m.text()));
await page.goto(`http://localhost:${PORT}/?user=NetTester&mocknet=1`);

const ok = await page.evaluate(async () => {
  const net = await import("/js/chirp/net.js");
  const received = [];
  await net.start({ onEvent: (e) => received.push(e), onRoster: () => {} });
  const ev = await net.post("hello from net");
  // loopback delivered our own event:
  if (!received.find((e) => e.id === ev.id)) throw new Error("no loopback");
  if (received[0].text !== "hello from net") throw new Error("bad text");
  // roster includes self after hello (self-entry not guaranteed in mocknet; skip)
  return true;
});
console.log("net verify:", ok ? "PASS" : "FAIL");
await browser.close();
if (!ok) process.exit(1);
```

Run:
```bash
python3 dev-server.py 8099 & SRV=$!; sleep 1
PORT=8099 node scripts/chirp/verify-net.mjs
kill $SRV
```
Expected: `net verify: PASS`. (`?mocknet=1` forces `ensureOnline()` to resolve in the sandbox.)

- [ ] **Step 4: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean. (If tsc flags the unused `sendPush` destructure, keep it — it's used by `recvPush` wiring; if lint flags the unused `sendEvt`/etc. params, prefix with `_` or wire them.)

- [ ] **Step 5: Commit**

```bash
git add js/chirp/net.js scripts/chirp/verify-net.mjs
git commit -m "feat(chirp): yore-feed network service (broadcast, roster, backfill)"
```

---

### Task 5: App scaffold — icon, manifest, registry, empty window

A launchable Chirp app: a singleton window with `yore-tabs` (Firehose · Following · Profile) and a `yore-statusbar`, no feed logic yet. Deliverable: Chirp appears in the Start menu and opens.

**Files:**
- Create: `img/icons/yore/chirp.svg`
- Modify: `css/icons.css` (add `.px-chirp`)
- Create: `js/apps/chirp/manifest.js`
- Create: `js/apps/chirp/template.html`
- Create: `js/apps/chirp/style.css`
- Create: `js/apps/chirp/index.js`
- Modify: `js/app-registry.js` (import + registry entry)

**Interfaces:**
- Consumes: `mountWindow` (`js/app-mount.js`), `showWindowGroup`/`hideWindowGroup` (`js/window-actions.js`), `loadTemplate` (`js/template-loader.js`), `importCss` (`js/css-import.js`).
- Produces: `create()` → `{ show, hide, isVisible, onQuit }`; `manifest` export for the registry.

- [ ] **Step 1: Draw the icon**

Create `img/icons/yore/chirp.svg` — a simple bird glyph, single-color, 24×24 viewBox, using `currentColor`:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
  <path d="M4 14h2v2H4zM6 12h2v2H6zM8 10h2v2H8zM10 8h2v2h-2zM12 6h4v2h-4zM16 8h2v4h-2zM14 12h2v2h-2zM10 14h4v2h-4zM8 16h6v2H8zM16 4h2v2h-2z"/>
</svg>
```

- [ ] **Step 2: Register the glyph class**

Add to `css/icons.css` (follow the existing `.px-*` mask pattern in that file — open it, copy a neighbor like `.px-lime`, and mirror it):

```css
.px-chirp {
  -webkit-mask-image: url(../img/icons/yore/chirp.svg);
  mask-image: url(../img/icons/yore/chirp.svg);
}
```

Run: `grep -n "px-lime" css/icons.css` first to confirm the exact property set used (some entries set `mask-size`/`mask-repeat` via a shared base rule). Match the neighbor exactly.

- [ ] **Step 3: Rebuild the icon manifest**

Run: `python3 scripts/build-icon-manifest.py`
Expected: regenerates the manifest including `chirp.svg`. Stage whatever file it writes.

- [ ] **Step 4: Write the manifest**

```js
// js/apps/chirp/manifest.js
export const manifest = {
  label: "Chirp",
  kind: "app",
  category: "internet",
  icon: "px-chirp",
  description: "P2P microblog — post notes, follow people.",
  keywords: ["twitter", "microblog", "feed", "social", "posts", "follow", "tweet", "chirp"],
  module: () => import("./index.js"),
};
```

- [ ] **Step 5: Write the template**

```html
<!-- js/apps/chirp/template.html -->
<template id="tpl-chirp">
  <div class="chirp-root">
    <yore-tabs class="chirp-tabs">
      <yore-tab value="firehose" active>Firehose</yore-tab>
      <yore-tab value="following">Following</yore-tab>
      <yore-tab value="profile">Profile</yore-tab>
    </yore-tabs>
    <div class="chirp-view" data-view="firehose">
      <div class="chirp-composer">
        <textarea class="chirp-compose-text" maxlength="280" placeholder="What's happening?"></textarea>
        <div class="chirp-compose-row">
          <span class="chirp-charcount">280</span>
          <button class="chirp-post-btn" disabled>Chirp</button>
        </div>
      </div>
      <div class="chirp-feed" data-feed="firehose"></div>
    </div>
    <div class="chirp-view" data-view="following" hidden>
      <div class="chirp-feed" data-feed="following"></div>
      <yore-empty data-overlay hidden>No posts from people you follow yet.</yore-empty>
    </div>
    <div class="chirp-view" data-view="profile" hidden>
      <div class="chirp-profile"></div>
      <div class="chirp-feed" data-feed="profile"></div>
    </div>
    <yore-statusbar class="chirp-status yore-selectable">offline</yore-statusbar>
  </div>
</template>
```

- [ ] **Step 6: Write minimal styles**

```css
/* js/apps/chirp/style.css — shadow-scoped (bare selectors). */
.chirp-root { display: flex; flex-direction: column; height: 100%; }
.chirp-view { flex: 1 1 auto; overflow-y: auto; min-height: 0; position: relative; }
.chirp-composer { padding: 8px; border-bottom: 1px solid rgb(var(--c-fg) / 0.15); }
.chirp-compose-text {
  width: 100%; min-height: 56px; resize: vertical; box-sizing: border-box;
}
.chirp-compose-row { display: flex; justify-content: space-between; align-items: center; margin-top: 4px; }
.chirp-charcount { opacity: 0.6; font-variant-numeric: tabular-nums; }
.chirp-feed { display: flex; flex-direction: column; }
.chirp-post {
  padding: 8px; border-bottom: 1px solid rgb(var(--c-fg) / 0.1); cursor: var(--cursor-default);
}
.chirp-post-head { display: flex; gap: 6px; align-items: baseline; }
.chirp-post-name { font-weight: bold; }
.chirp-post-handle { opacity: 0.55; }
.chirp-post-time { opacity: 0.55; margin-left: auto; }
.chirp-post-text { white-space: pre-wrap; word-break: break-word; margin-top: 2px; }
.chirp-post-btn:disabled { opacity: 0.5; cursor: var(--cursor-not-allowed); }
:host([mobile]) .chirp-composer { padding: 6px; }
```

- [ ] **Step 7: Write the app entry (scaffold only — tab routing + lifecycle)**

```js
// js/apps/chirp/index.js
// Chirp — P2P microblog. Factory app: one singleton window with three
// tabs (Firehose, Following, Profile). This scaffold wires tab routing,
// window lifecycle, and a status line; feed/composer logic lands in the
// next tasks.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";

const APP_ID = "chirp";

export function create() {
  let win = null;
  let root = null;

  async function ensureWindow() {
    if (win) return win;
    const tpl = await loadTemplate("js/apps/chirp/template.html", "tpl-chirp");
    win = await mountWindow({
      app: APP_ID,
      title: "Chirp",
      singleton: true,
      width: 460,
      height: 600,
      styles: [styleSheet],
      setup(w, contentRoot) {
        root = contentRoot;
        root.appendChild(tpl.content.cloneNode(true));
        wireTabs(root);
      },
    });
    return win;
  }

  function wireTabs(r) {
    const tabs = r.querySelector(".chirp-tabs");
    tabs.addEventListener("tab-change", (e) => {
      const value = e.detail.value;
      for (const v of r.querySelectorAll(".chirp-view")) {
        v.hidden = v.getAttribute("data-view") !== value;
      }
    });
  }

  return {
    async show() {
      await ensureWindow();
      showWindowGroup(APP_ID);
    },
    hide() {
      hideWindowGroup(APP_ID);
    },
    isVisible() {
      const w = getSingletonWindow(APP_ID);
      return !!w && !w.classList.contains("minimized") && w.style.display !== "none";
    },
    onQuit() {
      win = null;
      root = null;
    },
  };
}
```

- [ ] **Step 8: Wire into the registry**

In `js/app-registry.js`, add the import alongside the other manifest imports (near line 97–99) and the registry entry (near line 188–190). Match the surrounding style exactly:

```js
import { manifest as chirpManifest } from "./apps/chirp/manifest.js";
```
```js
  chirp: chirpManifest,
```

Run: `grep -n "wireManifest\|wire:" js/app-registry.js` to find the exact insertion neighbors, then place `chirp` alphabetically/consistently with how others are ordered.

- [ ] **Step 9: Verify it launches via Playwright + screenshot**

Add `scripts/chirp/verify-launch.mjs`:

```js
import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`http://localhost:${PORT}/?user=Tester`);
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('yore-window[app="chirp"]', { timeout: 5000 });
await page.locator('yore-window[app="chirp"]').screenshot({ path: "/tmp/chirp-scaffold.png" });
console.log("launch verify: PASS");
await browser.close();
```

Run:
```bash
python3 dev-server.py 8099 & SRV=$!; sleep 1
PORT=8099 node scripts/chirp/verify-launch.mjs
kill $SRV
```
Expected: `launch verify: PASS`; `/tmp/chirp-scaffold.png` shows a window with three tabs, a composer, and a "offline" status bar.

- [ ] **Step 10: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean. (`getSingletonWindow` must exist — confirm with `grep -n "export function getSingletonWindow" js/app-mount.js`; if the visibility check helper differs, mirror how Wire's `isVisible` is implemented.)

- [ ] **Step 11: Commit**

```bash
git add img/icons/yore/chirp.svg css/icons.css js/apps/chirp/ js/app-registry.js scripts/chirp/verify-launch.mjs
# also stage the regenerated icon manifest from Step 3
git commit -m "feat(chirp): app scaffold — icon, manifest, registry, tabbed window"
```

---

### Task 6: Composer + live Firehose

Wire the composer to `net.post()` and render every event from `net.start({ onEvent })` into the Firehose, newest-first, hydrating from the seen-cache on open. This is the first end-to-end slice: type → post → appears live.

**Files:**
- Modify: `js/apps/chirp/index.js`

**Interfaces:**
- Consumes: `start`, `stop`, `post`, `getRoster` from `js/chirp/net.js`; `getSeen` from `js/chirp/store.js`; `current` from `js/identity.js`; `formatRelative`/`now` from `js/time.js` (confirm the relative-time helper name with `grep -n "export" js/time.js`).
- Produces: a `renderPost(event)` helper and a feed-render path reused by later tabs.

- [ ] **Step 1: Add render + wiring to `index.js`**

Add imports at top:
```js
import { start as netStart, stop as netStop, post as netPost } from "../../chirp/net.js";
import { getSeen } from "../../chirp/store.js";
import { current } from "../../identity.js";
import { now } from "../../time.js";
import { networkState } from "../../network/index.js";
```

Add these helpers inside `create()` (before `return`):
```js
  const known = new Set(); // event ids already in the DOM (dedupe)

  function shortPubkey(pk) {
    return pk ? pk.slice(0, 8) : "????????";
  }

  function relTime(ts) {
    const secs = Math.max(0, Math.round((now() - ts) / 1000));
    if (secs < 60) return `${secs}s`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m`;
    if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
    return `${Math.floor(secs / 86400)}d`;
  }

  function renderPost(event, rosterName) {
    const el = document.createElement("div");
    el.className = "chirp-post";
    el.dataset.id = event.id;
    el.dataset.author = event.author;
    const name = rosterName || shortPubkey(event.author);
    const head = document.createElement("div");
    head.className = "chirp-post-head";
    const nameEl = document.createElement("span");
    nameEl.className = "chirp-post-name";
    nameEl.textContent = name;
    const handle = document.createElement("span");
    handle.className = "chirp-post-handle";
    handle.textContent = "@" + shortPubkey(event.author);
    const time = document.createElement("span");
    time.className = "chirp-post-time";
    time.textContent = relTime(event.ts);
    head.append(nameEl, handle, time);
    const text = document.createElement("div");
    text.className = "chirp-post-text";
    text.textContent = event.text || "";
    el.append(head, text);
    return el;
  }

  function nameForAuthor(pubkey) {
    const r = getRosterRef().find((x) => x.pubkey === pubkey);
    return r ? r.screenName : "";
  }

  function prependToFeed(feedName, event) {
    const feed = root.querySelector(`.chirp-feed[data-feed="${feedName}"]`);
    if (!feed) return;
    feed.prepend(renderPost(event, nameForAuthor(event.author)));
  }

  function onEvent(event) {
    if (event.kind !== "post") return; // Phase 1: posts only
    if (known.has(event.id)) return;
    known.add(event.id);
    prependToFeed("firehose", event);
    updateStatus();
  }

  function updateStatus() {
    const status = root.querySelector(".chirp-status");
    if (status) status.textContent = networkState.get();
  }
```

(Use a small `getRosterRef` indirection so Task 7 can supply the live roster; for now:)
```js
  let rosterRef = [];
  function getRosterRef() {
    return rosterRef;
  }
```

In `setup()` after `wireTabs(root)`, add composer wiring:
```js
        wireComposer(root);
```
And define:
```js
  function wireComposer(r) {
    const ta = r.querySelector(".chirp-compose-text");
    const btn = r.querySelector(".chirp-post-btn");
    const count = r.querySelector(".chirp-charcount");
    ta.addEventListener("input", () => {
      const left = 280 - ta.value.length;
      count.textContent = String(left);
      btn.disabled = ta.value.trim().length === 0;
    });
    btn.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text) return;
      btn.disabled = true;
      try {
        await netPost(text);
        ta.value = "";
        count.textContent = "280";
      } catch (e) {
        console.error("[Chirp] post failed", e);
      }
    });
  }
```

In `show()`, after `showWindowGroup(APP_ID)`, start the network + hydrate:
```js
      await startNetwork();
```
Define:
```js
  let netStarted = false;
  async function startNetwork() {
    // hydrate from cache first so the feed isn't empty pre-connect
    const cached = await getSeen({ limit: 200 });
    for (const ev of cached.slice().reverse()) onEvent(ev);
    if (netStarted) return;
    netStarted = true;
    await netStart({
      onEvent,
      onRoster: (r) => {
        rosterRef = r;
      },
    });
    updateStatus();
  }
```

In `onQuit()`, tear the network down:
```js
    onQuit() {
      netStop();
      netStarted = false;
      known.clear();
      win = null;
      root = null;
    },
```

- [ ] **Step 2: Verify the time helper name**

Run: `grep -nE "export (function|const)" js/time.js`
Expected: `now` exists. If a relative-formatter already exists (e.g. `formatRelative`), prefer it over the local `relTime` and delete the local copy.

- [ ] **Step 3: End-to-end Playwright check + screenshot**

Add `scripts/chirp/verify-firehose.mjs`:

```js
import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => console.log("[page]", m.text()));
await page.goto(`http://localhost:${PORT}/?user=Poster&mocknet=1`);
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
const win = page.locator('yore-window[app="chirp"]');
await win.waitFor({ timeout: 5000 });
await win.locator(".chirp-compose-text").fill("first chirp!");
await win.locator(".chirp-post-btn").click();
await win.locator('.chirp-feed[data-feed="firehose"] .chirp-post').first().waitFor({ timeout: 5000 });
const text = await win.locator('.chirp-feed[data-feed="firehose"] .chirp-post-text').first().textContent();
if (text.trim() !== "first chirp!") throw new Error("post not rendered: " + text);
await win.screenshot({ path: "/tmp/chirp-firehose.png" });
console.log("firehose verify: PASS");
await browser.close();
```

Run:
```bash
python3 dev-server.py 8099 & SRV=$!; sleep 1
PORT=8099 node scripts/chirp/verify-firehose.mjs
kill $SRV
```
Expected: `firehose verify: PASS`; screenshot shows the posted note in the feed.

- [ ] **Step 4: Reload-persistence check**

Append to `verify-firehose.mjs` before `browser.close()` a reload + re-open and assert the post is still there (hydrated from `getSeen`):
```js
await page.reload();
await page.evaluate(async () => (await import("/js/app-registry.js")).openApp("chirp"));
const win2 = page.locator('yore-window[app="chirp"]');
await win2.locator('.chirp-feed[data-feed="firehose"] .chirp-post').first().waitFor({ timeout: 5000 });
console.log("persistence verify: PASS");
```
Re-run the script; expected: both PASS lines.

- [ ] **Step 5: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add js/apps/chirp/index.js scripts/chirp/verify-firehose.mjs
git commit -m "feat(chirp): composer + live Firehose with cache hydration"
```

---

### Task 7: Following filter, Profile view, follow/unfollow

Add the Following feed (Firehose filtered to followed pubkeys), the Profile view (a given author's posts + Follow/Unfollow), and click-name-to-open-profile. Follows drive both.

**Files:**
- Modify: `js/apps/chirp/index.js`

**Interfaces:**
- Consumes: `getFollows`, `isFollowing`, `follow`, `unfollow`, `TOPIC_FOLLOWS_CHANGED` from `js/chirp/lists.js`; `getSeen` from `js/chirp/store.js`; `on` from `js/bus.js`; `current` from `js/identity.js`.
- Produces: profile-open routing reused by Phase 2 (`chirp:user` scheme).

- [ ] **Step 1: Add follows state + Following render**

Add imports:
```js
import {
  getFollows,
  isFollowing,
  follow as doFollow,
  unfollow as doUnfollow,
  TOPIC_FOLLOWS_CHANGED,
} from "../../chirp/lists.js";
import { on as busOn } from "../../bus.js";
```

Add state + helpers in `create()`:
```js
  let followSet = new Set(); // pubkeys I follow
  let profilePubkey = null; // author currently shown in Profile tab

  async function refreshFollows() {
    const list = await getFollows();
    followSet = new Set(list.map((f) => f.pubkey));
    rebuildFollowing();
    if (profilePubkey) await renderProfileHeader(profilePubkey);
  }

  function rebuildFollowing() {
    const feed = root.querySelector('.chirp-feed[data-feed="following"]');
    const empty = root.querySelector('yore-empty[data-overlay]');
    if (!feed) return;
    feed.textContent = "";
    const seen = [...knownEvents.values()]
      .filter((e) => e.kind === "post" && followSet.has(e.author))
      .sort((a, b) => b.ts - a.ts);
    for (const ev of seen) feed.append(renderPost(ev, nameForAuthor(ev.author)));
    if (empty) empty.hidden = seen.length > 0;
  }
```

Change `known` (a Set of ids) to also retain the events, since Following + Profile need to re-filter. Replace the `known` Set with:
```js
  const knownEvents = new Map(); // id -> event
```
and in `onEvent`:
```js
  function onEvent(event) {
    if (event.kind !== "post") return;
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    prependToFeed("firehose", event);
    if (followSet.has(event.author)) {
      const feed = root.querySelector('.chirp-feed[data-feed="following"]');
      if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
      const empty = root.querySelector('yore-empty[data-overlay]');
      if (empty) empty.hidden = true;
    }
    if (profilePubkey === event.author) {
      const feed = root.querySelector('.chirp-feed[data-feed="profile"]');
      if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
    }
    updateStatus();
  }
```

- [ ] **Step 2: Add Profile rendering + open routing**

```js
  async function openProfile(pubkey, screenName) {
    profilePubkey = pubkey;
    // switch the tab UI to profile
    root.querySelector('yore-tabs.chirp-tabs').value = "profile";
    for (const v of root.querySelectorAll(".chirp-view")) {
      v.hidden = v.getAttribute("data-view") !== "profile";
    }
    await renderProfileHeader(pubkey, screenName);
    const feed = root.querySelector('.chirp-feed[data-feed="profile"]');
    feed.textContent = "";
    const posts = [...knownEvents.values()]
      .filter((e) => e.kind === "post" && e.author === pubkey)
      .sort((a, b) => b.ts - a.ts);
    for (const ev of posts) feed.append(renderPost(ev, screenName || nameForAuthor(pubkey)));
  }

  async function renderProfileHeader(pubkey, screenName) {
    const box = root.querySelector(".chirp-profile");
    if (!box) return;
    box.textContent = "";
    const me = current();
    const isMe = me && me.pubkey === pubkey;
    const name = screenName || nameForAuthor(pubkey) || shortPubkey(pubkey);
    const h = document.createElement("div");
    h.className = "chirp-profile-name";
    h.textContent = name;
    const handle = document.createElement("div");
    handle.className = "chirp-profile-handle";
    handle.textContent = "@" + shortPubkey(pubkey);
    box.append(h, handle);
    if (!isMe) {
      const btn = document.createElement("button");
      const following = await isFollowing(pubkey);
      btn.className = "chirp-follow-btn";
      btn.textContent = following ? "Unfollow" : "Follow";
      btn.addEventListener("click", async () => {
        if (await isFollowing(pubkey)) await doUnfollow(pubkey);
        else await doFollow(pubkey, name);
      });
      box.append(btn);
    }
  }
```

Make post names clickable → open profile. In `renderPost`, after building `nameEl`:
```js
    nameEl.style.cursor = "var(--cursor-pointer)";
    nameEl.addEventListener("click", () => openProfile(event.author, name));
```

- [ ] **Step 3: Subscribe to follows changes + initial load**

In `startNetwork()`, after hydration, before `netStart`:
```js
    await refreshFollows();
```
In `setup()` after `wireComposer(root)`:
```js
        const off = busOn(TOPIC_FOLLOWS_CHANGED, () => refreshFollows());
        cleanups.push(off);
```
Add `const cleanups = [];` in `create()` and run them in `onQuit`:
```js
    onQuit() {
      for (const fn of cleanups) {
        try {
          fn();
        } catch {}
      }
      cleanups.length = 0;
      netStop();
      netStarted = false;
      knownEvents.clear();
      followSet = new Set();
      profilePubkey = null;
      win = null;
      root = null;
    },
```

- [ ] **Step 4: Add minimal profile styles**

Append to `style.css`:
```css
.chirp-profile { padding: 10px; border-bottom: 1px solid rgb(var(--c-fg) / 0.15); }
.chirp-profile-name { font-weight: bold; font-size: 1.2em; }
.chirp-profile-handle { opacity: 0.55; margin-bottom: 6px; }
.chirp-follow-btn { cursor: var(--cursor-pointer); }
```

- [ ] **Step 5: Playwright check — follow filters the Following feed**

Add `scripts/chirp/verify-following.mjs`:

```js
import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => console.log("[page]", m.text()));
await page.goto(`http://localhost:${PORT}/?user=Me&mocknet=1`);
await page.evaluate(async () => (await import("/js/app-registry.js")).openApp("chirp"));
const win = page.locator('yore-window[app="chirp"]');
await win.waitFor({ timeout: 5000 });

// Inject a foreign post directly via onEvent path: post one ourselves and
// one as a fake author by seeding the seen-store + dispatching.
await page.evaluate(async () => {
  const store = await import("/js/chirp/store.js");
  const lists = await import("/js/chirp/lists.js");
  await store.putSeen({ id: "ext1", v: 1, kind: "post", author: "f".repeat(64), ts: 1, text: "from followed" });
  await lists.follow("f".repeat(64), "Followed");
});
// reopen to hydrate + apply follows
await page.evaluate(async () => (await import("/js/app-registry.js")).openApp("chirp"));
await win.locator('yore-tab[value="following"]').click();
await win.locator('.chirp-feed[data-feed="following"] .chirp-post-text').first().waitFor({ timeout: 5000 });
const t = await win.locator('.chirp-feed[data-feed="following"] .chirp-post-text').first().textContent();
if (t.trim() !== "from followed") throw new Error("following filter wrong: " + t);
await win.screenshot({ path: "/tmp/chirp-following.png" });
console.log("following verify: PASS");
await browser.close();
```

Run:
```bash
python3 dev-server.py 8099 & SRV=$!; sleep 1
PORT=8099 node scripts/chirp/verify-following.mjs
kill $SRV
```
Expected: `following verify: PASS`.

- [ ] **Step 6: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean. Confirm `yore-tabs` exposes a settable `.value` and emits `tab-change` (`grep -n "tab-change\|set value" js/components/yore-tabs.js`); adapt if the property/event names differ.

- [ ] **Step 7: Commit**

```bash
git add js/apps/chirp/index.js js/apps/chirp/style.css scripts/chirp/verify-following.mjs
git commit -m "feat(chirp): Following filter + Profile view + follow/unfollow"
```

---

### Task 8: Backfill on (re)connect + `chirp:` profile scheme

When a peer you follow becomes reachable, pull their recent posts once (`backfillFrom`), then rely on live broadcasts. Also handle the `chirp:user?pk=…` scheme to open a profile from elsewhere (Surf, links). True multi-peer is verified on the PR preview (sandbox can't relay).

**Files:**
- Modify: `js/apps/chirp/index.js`
- Modify: `js/chirp/net.js` (expose roster-change driven backfill hook)

**Interfaces:**
- Consumes: `backfillFrom`, `getRoster` from `js/chirp/net.js`; `parseSchemeUrl` from `js/url-schemes.js` (confirm the dispatch entry point — `grep -n "export" js/url-schemes.js`).
- Produces: `openFile`-style scheme handler on the app instance.

- [ ] **Step 1: Trigger backfill on roster change for followed peers**

In `index.js`, track which pubkeys we've already backfilled this session and the latest seen ts per author:
```js
  const backfilled = new Set();

  function lastTsForAuthor(pubkey) {
    let max = 0;
    for (const e of knownEvents.values()) if (e.author === pubkey && e.ts > max) max = e.ts;
    return max;
  }

  async function maybeBackfill(roster) {
    for (const r of roster) {
      if (!followSet.has(r.pubkey)) continue;
      if (backfilled.has(r.pubkey)) continue;
      backfilled.add(r.pubkey);
      await netBackfillFrom(r.pubkey, lastTsForAuthor(r.pubkey));
    }
  }
```
Import it:
```js
import { start as netStart, stop as netStop, post as netPost, backfillFrom as netBackfillFrom } from "../../chirp/net.js";
```
Wire it into the `onRoster` handler in `startNetwork`:
```js
      onRoster: (r) => {
        rosterRef = r;
        maybeBackfill(r);
      },
```
Reset `backfilled` in `onQuit` (add `backfilled.clear();`).

- [ ] **Step 2: Add the `chirp:` scheme handler**

Add an `openFile`/scheme method on the returned instance:
```js
    async openUrl(url) {
      // chirp:user?pk=<hex>
      const m = /[?&]pk=([0-9a-fA-F]{64})/.exec(url || "");
      await this.show();
      if (m) await openProfile(m[1], "");
    },
```
Confirm how schemes dispatch to an app (`grep -n "openUrl\|dispatchUrl\|openFile" js/url-schemes.js js/app-registry.js`) and name the method to match the registry's expectation. If schemes call `openFile(path)`, route through that instead.

- [ ] **Step 3: Multi-peer note (manual, on preview)**

Add a checklist note to the PR body (not a code step): "Backfill + multi-peer broadcast verified on the PR preview deploy with two browser profiles — peer A posts while B is closed; B opens, follows A, and sees A's post arrive via backfill, then a new post via live broadcast." The sandbox can't run real relays, so this is preview-only.

- [ ] **Step 4: Single-peer regression check**

Re-run the prior harnesses to ensure nothing broke:
```bash
python3 dev-server.py 8099 & SRV=$!; sleep 1
PORT=8099 node scripts/chirp/verify-firehose.mjs
PORT=8099 node scripts/chirp/verify-following.mjs
kill $SRV
```
Expected: all PASS.

- [ ] **Step 5: Typecheck + lint + format**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add js/apps/chirp/index.js js/chirp/net.js
git commit -m "feat(chirp): backfill followed peers on connect + chirp: profile scheme"
```

---

### Task 9: Full verification, screenshots, and PR

Run all gates, capture screenshots with sidecars per the project convention, and open the PR.

**Files:**
- Create: `.screenshots/<branch>/chirp-firehose.{png,md}`, `chirp-following.{png,md}`, `chirp-profile.{png,md}`

- [ ] **Step 1: Run all four CI gates**

Run: `bun run lint && bun run format:check && bun run typecheck && bun test`
Expected: all green, zero lint warnings. Fix anything red before proceeding (`bun run format` / `bun run lint:fix` for auto-fixable).

- [ ] **Step 2: Capture committed screenshots**

Determine branch: `git rev-parse --abbrev-ref HEAD`. Create `.screenshots/<branch>/`. Re-run the firehose + following + a profile capture, saving PNGs into that dir (adapt the harness `path:` targets). For each PNG write the mandatory sidecar `.md`:

```md
# Chirp Firehose

**Shows:** the global Firehose with a composed post rendered.
**Area:** js/apps/chirp/
**Used in:** PR #<n> · commit <sha8>
**Captured:** 2026-06-21

![Chirp firehose feed](./chirp-firehose.png)
```
(Repeat for `chirp-following.md`, `chirp-profile.md`.)

- [ ] **Step 3: Commit screenshots**

```bash
BR=$(git rev-parse --abbrev-ref HEAD)
git add ".screenshots/$BR/"
git commit -m "docs(chirp): phase 1 screenshots"
```

- [ ] **Step 4: Surface screenshots to the user**

Use `SendUserFile` to send the three PNGs so Eric sees them in-session.

- [ ] **Step 5: Push + open the PR**

```bash
git push -u origin "$(git rev-parse --abbrev-ref HEAD)"
SHA=$(git rev-parse HEAD)
```
Open a PR with `gh pr create`. In the body, embed each screenshot inline with the authenticated blob form pinned to the full SHA:
```md
![Chirp firehose](https://github.com/codebutler/pc/blob/<SHA>/.screenshots/<branch>/chirp-firehose.png?raw=true)
<sub>Provenance: `.screenshots/<branch>/chirp-firehose.md`</sub>
```
Include the Phase-1 scope, the multi-peer-on-preview note from Task 8 Step 3, and the standard footer:
```
🤖 Generated with [Claude Code](https://claude.com/claude-code)
```
Expected: PR opens; pr-preview workflow comments a preview link.

- [ ] **Step 6: Verify on the preview deploy**

Once the preview link is live, open it in two browser profiles and run the multi-peer backfill scenario from Task 8 Step 3. Confirm a post made while a peer was closed arrives via backfill on reconnect.

---

## Self-Review

**Spec coverage (Phase 1 scope):**
- §2 spine (app + hoisted service, own room) → Tasks 1–8. ✓
- §3 live broadcast (no polling) → Task 4 `post`/`evt` + Task 6 render. ✓
- §3 durable fetch / backfill → Task 4 `feedReq`/`feedResp` + Task 8. ✓ (media `mediaReq` deferred to Phase 3 — `eventPush`/`push` stubbed in Task 4 for Phase 2.)
- §4 `post` kind, signed + content-addressed + verify → Task 1. ✓ (other kinds Phase 2.)
- §5 durable store + bounded seen-cache → Task 2; follows.json → Task 3. ✓ (blocks.json, media blobs Phase 3.)
- §6 Firehose/Following/Profile tabs, composer, post row, follow/unfollow → Tasks 5–7. ✓ (Notifications tab Phase 3; thread view Phase 2.)
- §11 bun test (protocol) + Playwright + preview multi-peer + screenshots + gates → Tasks 1, 6–9. ✓

**Deferred to later plans (intentional, not gaps):** replies/threads, likes, reposts/quote, @-mentions, hashtags (Phase 2); images/media transfer, Notifications tab, tray icon, blocking (Phase 3). The Phase-1 `net.js` already stubs `push`/`eventPush` so Phase 2 wires onto it without a rewrite.

**Placeholder scan:** No TBD/TODO. Several steps end with "confirm the real signature with grep and adapt" — these are deliberate guards against the few signatures not read verbatim (VFS `write`, identity field name, `yore-tabs` value/event, time helper, scheme dispatch), each with the exact grep to run and the specific adaptation point. They are verification steps, not placeholders.

**Type consistency:** `knownEvents` (Map) is introduced in Task 7 replacing Task 6's `known` (Set) — Task 7 Step 1 explicitly states the replacement and updates `onEvent`. `renderPost`, `nameForAuthor`, `prependToFeed`, `updateStatus`, `startNetwork`, `cleanups`, `backfilled` names are consistent across Tasks 6–8. Service signatures (`makeEvent`, `verifyEvent`, `putSeen`, `getMyEventsSince`, `getSeen`, `follow`, `getFollows`, `start`, `post`, `backfillFrom`) match between their defining task and every consumer.
