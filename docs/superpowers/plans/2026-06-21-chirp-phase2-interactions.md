# Chirp Phase 2 — Interactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the social interactions on top of Phase 1's core feed — replies/threads, likes, reposts/quotes, @-mentions, and hashtags — all as signed events.

**Architecture:** Phase 2 is purely additive over the Phase 1 seams. New event *kinds* (`reply` via `replyTo`, `repost`, `like`) join `post` in the generic `protocol.js` envelope; `net.js` gains a targeted `eventPush` (deliver a signed event to one author's host, used for replies/mentions/likes so the target is notified even when not in the room) alongside the existing broadcast; `index.js` learns to render the new kinds — an action row (Reply · Repost · Like) with derived counts, a thread view, quote rendering, linkified @mentions/#hashtags, and a hashtag filter. Inbound events already flow through `net.js`'s `verifyEvent`-gated `ingest`; the only change there is exposing the `push` sender.

**Tech Stack:** Same as Phase 1 — vanilla ES modules, WebCrypto Ed25519, Trystero, IndexedDB, shadow-DOM yore-window. `bun test` for the pure `protocol.js` additions; Playwright (headless Chromium `--no-sandbox`, `CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell`) for DOM; PR preview for true multi-peer push.

**Spec:** `docs/superpowers/specs/2026-06-21-chirp-design.md` (§3 `eventPush`, §4 kinds + mention/hashtag parsing, §6 post row actions/thread/hashtag views). **Builds on Phase 1** (merged or in PR #256): `js/chirp/{protocol,store,lists,net}.js`, `js/apps/chirp/{index.js,template.html,style.css}`.

**Out of scope (Phase 3, separate plan):** images/media, the Notifications tab, the tray icon, blocking. Phase 2 delivers reply/like/repost events to a target's host via `eventPush`, but the *Notifications surface* that displays them is Phase 3 — Phase 2 events simply land in the store and render inline (a reply appears in its thread; a like bumps a count). Do NOT build a Notifications tab or tray icon here.

## Global Constraints

- **No build step.** Vanilla ES modules; relative import/asset paths only. **No remote/CDN deps.**
- **No cross-app imports.** `js/apps/chirp/*` must not import `js/apps/<other>/*`. For @-mention autocomplete, do NOT import Buzz's popover — read it as a *pattern* reference (`js/apps/buzz/popover.js`) and build Chirp's own, or hoist a shared helper only if genuinely reused (it isn't yet — build local).
- **Shadow-DOM isolation.** Query body via the content `root`, never `win.querySelector`. Bare selectors in `style.css`; `:host([mobile])` for mobile. Body-mounted floaters (a mention-autocomplete popover) render into `document.body` and adopt their CSS globally (the documented exception).
- **Factory pattern, no module-level mutable state** (closure-local only); teardown in `onQuit` — any new popover/listener must be cleaned up.
- **UI primitives only.** SVG `px-*` glyphs (never emoji/text glyphs) for the Reply/Repost/Like buttons — draw new ones in `img/icons/yore/` if no existing glyph fits, register a `px-` class, run `python3 scripts/build-icon-manifest.py`. `.is-selected`/`.is-active` for toggled state (e.g. a liked button). Theme tokens for color; `cursor: var(--cursor-*)`; VT323 inherited. **One icon, one meaning per toolbar.**
- **SECURITY: every inbound event (evt/fresp/push) stays `verifyEvent`-gated.** New kinds must not bypass it. A `like`/`repost`/`reply` is only counted/rendered if it verifies. Identity: `current()` exposes `signingPubkey` (hex) + `signingPrivateKey` (CryptoKey) — there is NO `.pubkey`.
- **Event `ts` is a number** (`now().getTime()`), never a bare `Date` (a Date serializes to a string over Trystero → NaN math). All new event-creating paths follow this.
- **Network-visible identifiers use `cb`.** Trystero action names ≤ 12 bytes (existing: evt, hello, freq, fresp, push — Phase 2 adds none).
- **CI gates (all four before PR):** `bun run lint` (oxlint, zero warnings) · `bun run format:check` (oxfmt) · `bun run typecheck` (`bunx tsc -p jsconfig.json`) · `bun test` (currently 699 pass — keep green).

---

## File Structure

```
js/chirp/protocol.js        + REPLY/REPOST/LIKE kinds; + parseMentions, parseHashtags (pure)
js/chirp/protocol.test.js   + tests for the new kinds' verifiability + parsers
js/chirp/net.js             + expose sendPush; + eventPush(pubkey, event);
                            + reply()/repost()/like() publishers (broadcast + targeted push)
js/chirp/interactions.js    NEW pure-ish helper: derive counts/threads from an event list
                            (likesFor, repostsFor, repliesTo, likedBy) — bun-testable
js/chirp/interactions.test.js  NEW bun tests for the derivation helpers
js/apps/chirp/index.js      + onEvent accepts new kinds; + action row (Reply/Repost/Like+counts);
                            + thread view; + quote/repost rendering; + linkified mentions/hashtags;
                            + mention autocomplete; + hashtag filter view
js/apps/chirp/template.html + thread-view container; + hashtag-view container
js/apps/chirp/style.css     + action row, thread, quote, mention/hashtag link, popover styles
img/icons/yore/               + reply/repost/like glyphs if none fit; css/icons.css + px- classes
scripts/chirp/              + verify-interactions.mjs, verify-threads.mjs, verify-mentions.mjs,
                            verify-hashtags.mjs (Playwright)
```

**Why `interactions.js` is its own module:** count/thread derivation is pure list logic (given all known events, compute likes/replies/reposts for a target). Isolating it keeps it bun-testable and keeps `index.js` focused on DOM. It imports nothing with side effects.

---

### Task 1: Protocol — new kinds + mention/hashtag parsing (`js/chirp/protocol.js`)

Pure additions, bun-tested. A reply is a `post` event carrying `replyTo`; repost and like are new kinds.

**Files:**
- Modify: `js/chirp/protocol.js`
- Modify: `js/chirp/protocol.test.js`

**Interfaces:**
- Produces:
  - `EVENT_KINDS = { POST: "post", REPOST: "repost", LIKE: "like" }` (reply stays a POST with a `replyTo` field — no separate kind).
  - `parseMentions(text): string[]` — lowercased unique screen-name tokens after `@` (e.g. `"@alice hi @Bob"` → `["alice", "bob"]`). Token grammar: `@` followed by 1–32 of `[A-Za-z0-9_]`.
  - `parseHashtags(text): string[]` — lowercased unique tags after `#` (same grammar, `#` prefix).
  - (Event builders stay in `net.js`; `makeEvent` is already generic.)

- [ ] **Step 1: Write failing tests**

Add to `js/chirp/protocol.test.js`:
```js
import {
  makeEvent, verifyEvent, EVENT_KINDS, parseMentions, parseHashtags,
} from "./protocol.js";

test("a reply is a post carrying replyTo, and verifies", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 5, text: "re: hi", replyTo: "parent-id" },
    kp.privateKey,
  );
  expect(ev.kind).toBe("post");
  expect(ev.replyTo).toBe("parent-id");
  expect(await verifyEvent(ev)).toBe(true);
});

test("like and repost events verify and carry target", async () => {
  const { kp, pubHex } = await makeKeypair();
  const like = await makeEvent(
    { kind: EVENT_KINDS.LIKE, author: pubHex, ts: 1, target: "post-id" },
    kp.privateKey,
  );
  const repost = await makeEvent(
    { kind: EVENT_KINDS.REPOST, author: pubHex, ts: 2, target: "post-id", comment: "nice" },
    kp.privateKey,
  );
  expect(like.kind).toBe("like");
  expect(like.target).toBe("post-id");
  expect(repost.comment).toBe("nice");
  expect(await verifyEvent(like)).toBe(true);
  expect(await verifyEvent(repost)).toBe(true);
});

test("parseMentions extracts unique lowercased handles", () => {
  expect(parseMentions("hey @Alice and @bob and @Alice!")).toEqual(["alice", "bob"]);
  expect(parseMentions("no mentions here")).toEqual([]);
  expect(parseMentions("email like a@b.com is not a mention")).toEqual([]); // @ must start a token
});

test("parseHashtags extracts unique lowercased tags", () => {
  expect(parseHashtags("#p2p is #Cool and #cool")).toEqual(["p2p", "cool"]);
  expect(parseHashtags("nothing")).toEqual([]);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `bun test js/chirp/protocol.test.js`
Expected: FAIL — `EVENT_KINDS.LIKE` undefined, `parseMentions`/`parseHashtags` not exported.

- [ ] **Step 3: Implement**

In `js/chirp/protocol.js`, extend the kinds and add the parsers:
```js
export const EVENT_KINDS = { POST: "post", REPOST: "repost", LIKE: "like" };

// A mention/hashtag token: the sigil, then 1–32 word chars, not preceded
// by a word char (so emails like a@b don't match). Returns lowercased
// unique values in first-seen order.
function parseTokens(text, sigil) {
  if (typeof text !== "string") return [];
  const re = new RegExp(`(^|[^\\w])\\${sigil}([A-Za-z0-9_]{1,32})`, "g");
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(text)) !== null) {
    const tok = m[2].toLowerCase();
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

export function parseMentions(text) {
  return parseTokens(text, "@");
}

export function parseHashtags(text) {
  return parseTokens(text, "#");
}
```

- [ ] **Step 4: Run tests — pass**

Run: `bun test js/chirp/protocol.test.js`
Expected: PASS (all prior + 4 new).

- [ ] **Step 5: Gates**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add js/chirp/protocol.js js/chirp/protocol.test.js
git commit -m "feat(chirp): reply/repost/like kinds + mention/hashtag parsing"
```

---

### Task 2: Net — `eventPush` + reply/repost/like publishers (`js/chirp/net.js`)

Expose the `push` sender, add a targeted `eventPush`, and add publisher functions that build a signed event, store it, broadcast it, and push it to the relevant target author(s).

**Files:**
- Modify: `js/chirp/net.js`
- Create: `scripts/chirp/verify-interactions.mjs`

**Interfaces:**
- Consumes: existing `makeEvent`, `EVENT_KINDS`, `current`, `now`, `putMyEvent`, `putSeen`, `pubkeyToPeer`.
- Produces:
  - `eventPush(pubkey, event): void` — send one signed event to that pubkey's peer if reachable (no-op if not in roster). Best-effort.
  - `reply(text, parentId, parentAuthor): Promise<event>` — a `post` with `replyTo: parentId`; broadcast + `eventPush(parentAuthor, …)`; also push to any `parseMentions` targets resolved via roster.
  - `like(target, targetAuthor): Promise<event>` — a `like` event; broadcast + `eventPush(targetAuthor, …)`.
  - `repost(target, targetAuthor, comment): Promise<event>` — a `repost` event (comment optional); broadcast + `eventPush(targetAuthor, …)`.
  - A private `publish(event, pushTo = [])` helper used by `post`/`reply`/`like`/`repost` to DRY the store+broadcast+push sequence; refactor the existing `post()` to use it.
  - `resolveMention(handle): string | null` — map a lowercased screen name to a pubkey via the current roster (first match), or null.

- [ ] **Step 1: Refactor `post` onto a shared `publish`, add senders**

Replace the action return + `post` with the shared helper and the new publishers. In `setupActions`, capture the push sender (it's currently `_sendPush`):
```js
  const [sendPush, recvPush] = r.makeAction("push");
  ...
  return { sendEvt, sendHello, sendFreq, sendFresp, sendPush };
```
Add near `post`:
```js
import { parseMentions } from "./protocol.js"; // add to the existing protocol import

// Store locally, broadcast to the room, and best-effort push to specific
// target authors (so they get it even if not currently in the room).
async function publish(event, pushTo = []) {
  await putMyEvent(event);
  await putSeen(event);
  actions?.sendEvt(event);
  for (const pk of new Set(pushTo)) {
    if (pk && pk !== event.author) eventPush(pk, event);
  }
  handlers.onEvent?.(event); // loopback so it shows immediately
  return event;
}

export function eventPush(pubkey, event) {
  if (!actions) return;
  const peerId = pubkeyToPeer.get(pubkey);
  if (peerId) actions.sendPush(event, peerId);
}

export function resolveMention(handle) {
  const h = String(handle || "").toLowerCase();
  for (const r of roster.values()) {
    if ((r.screenName || "").toLowerCase() === h) return r.pubkey;
  }
  return null;
}

function mentionTargets(text) {
  const out = [];
  for (const h of parseMentions(text)) {
    const pk = resolveMention(h);
    if (pk) out.push(pk);
  }
  return out;
}
```
Refactor `post`:
```js
export async function post(text) {
  const c = current();
  const event = await makeEvent(
    { kind: EVENT_KINDS.POST, author: c.signingPubkey, ts: now().getTime(), text },
    c.signingPrivateKey,
  );
  return publish(event, mentionTargets(text));
}

export async function reply(text, parentId, parentAuthor) {
  const c = current();
  const event = await makeEvent(
    { kind: EVENT_KINDS.POST, author: c.signingPubkey, ts: now().getTime(), text, replyTo: parentId },
    c.signingPrivateKey,
  );
  return publish(event, [parentAuthor, ...mentionTargets(text)]);
}

export async function like(target, targetAuthor) {
  const c = current();
  const event = await makeEvent(
    { kind: EVENT_KINDS.LIKE, author: c.signingPubkey, ts: now().getTime(), target },
    c.signingPrivateKey,
  );
  return publish(event, [targetAuthor]);
}

export async function repost(target, targetAuthor, comment) {
  const c = current();
  const fields = { kind: EVENT_KINDS.REPOST, author: c.signingPubkey, ts: now().getTime(), target };
  if (comment) fields.comment = comment;
  const event = await makeEvent(fields, c.signingPrivateKey);
  return publish(event, [targetAuthor]);
}
```
(`recvPush` already routes to `ingest` — unchanged. `ingest` already `verifyEvent`-gates — so a pushed reply/like/repost is verified before it's stored/surfaced.)

- [ ] **Step 2: Single-peer wiring harness**

Create `scripts/chirp/verify-interactions.mjs` (mirror verify-net.mjs; use the CHROMIUM_PATH override). It imports `js/chirp/net.js`, starts with an `onEvent` collector, then calls `like`, `repost`, `reply` and asserts each returns an event of the right kind that loops back through `onEvent`, and that `verifyEvent` is true for each:
```js
import { chromium } from "playwright";
const exe = process.env.CHROMIUM_PATH;
const b = await chromium.launch({ args: ["--no-sandbox"], ...(exe ? { executablePath: exe } : {}) });
const p = await b.newPage();
const errs = []; p.on("pageerror", (e) => errs.push(e.message));
await p.goto(`http://localhost:${process.env.PORT || 8099}/?user=Acts&mocknet=1`);
const ok = await p.evaluate(async () => {
  const net = await import("/js/chirp/net.js");
  const proto = await import("/js/chirp/protocol.js");
  const got = [];
  await net.start({ onEvent: (e) => got.push(e), onRoster: () => {} });
  const base = await net.post("parent #tag @nobody");
  const lk = await net.like(base.id, base.author);
  const rp = await net.repost(base.id, base.author, "quote!");
  const re = await net.reply("a reply", base.id, base.author);
  for (const ev of [base, lk, rp, re]) if (!(await proto.verifyEvent(ev))) throw new Error("verify failed " + ev.kind);
  if (lk.kind !== "like" || lk.target !== base.id) throw new Error("bad like");
  if (rp.kind !== "repost" || rp.comment !== "quote!") throw new Error("bad repost");
  if (re.replyTo !== base.id) throw new Error("bad reply");
  if (!got.find((e) => e.id === lk.id)) throw new Error("like not looped back");
  return true;
});
if (errs.length) throw new Error("page errors: " + errs.join("; "));
console.log("interactions verify:", ok ? "PASS" : "FAIL");
await b.close();
if (!ok) process.exit(1);
```

- [ ] **Step 3: Run the harness**

```bash
cd /home/vbvntv/Code/pc/.claude/worktrees/chirp-phase1
CH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell
CHROMIUM_PATH=$CH python3 dev-server.py 8099 >/dev/null 2>&1 & SRV=$!; sleep 1
CHROMIUM_PATH=$CH PORT=8099 node scripts/chirp/verify-interactions.mjs; RC=$?; kill $SRV; exit $RC
```
Expected: `interactions verify: PASS`.

- [ ] **Step 4: Gates**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check && bun test js/`
Expected: clean, 703+ pass. (If tsc/lint flags the `like`/`repost` reserved-ish names or the new `fields` object typing, adapt minimally — they're plain functions/objects.)

- [ ] **Step 5: Commit**

```bash
git add js/chirp/net.js scripts/chirp/verify-interactions.mjs
git commit -m "feat(chirp): eventPush + reply/repost/like publishers"
```

---

### Task 3: Interaction-derivation helper (`js/chirp/interactions.js`)

Pure functions to compute counts/threads from the full event set. Bun-tested.

**Files:**
- Create: `js/chirp/interactions.js`
- Create: `js/chirp/interactions.test.js`

**Interfaces:**
- Produces (all take `events: event[]` — the caller passes `[...knownEvents.values()]`):
  - `likesFor(events, postId): string[]` — unique author pubkeys of `like` events targeting `postId` (dedupe per author — one like each).
  - `repostsFor(events, postId): event[]` — `repost` events targeting `postId`.
  - `repliesTo(events, postId): event[]` — `post` events whose `replyTo === postId`, oldest-first.
  - `likedBy(events, postId, pubkey): boolean` — did `pubkey` like `postId`.
  - `topLevelPosts(events): event[]` — `post` events with no `replyTo` (for feeds that hide replies), newest-first.

- [ ] **Step 1: Write failing tests** (`js/chirp/interactions.test.js`)

```js
import { test, expect } from "bun:test";
import { likesFor, repostsFor, repliesTo, likedBy, topLevelPosts } from "./interactions.js";

const ev = (o) => ({ kind: "post", ...o });
const FIX = [
  ev({ id: "p1", author: "a", ts: 1, text: "root" }),
  ev({ id: "r1", author: "b", ts: 2, text: "reply", replyTo: "p1" }),
  ev({ id: "r2", author: "c", ts: 3, text: "reply2", replyTo: "p1" }),
  { kind: "like", id: "l1", author: "b", ts: 4, target: "p1" },
  { kind: "like", id: "l2", author: "b", ts: 5, target: "p1" }, // dup author
  { kind: "like", id: "l3", author: "c", ts: 6, target: "p1" },
  { kind: "repost", id: "rp1", author: "d", ts: 7, target: "p1", comment: "yes" },
];

test("likesFor dedupes per author", () => {
  expect(likesFor(FIX, "p1").sort()).toEqual(["b", "c"]);
});
test("likedBy", () => {
  expect(likedBy(FIX, "p1", "b")).toBe(true);
  expect(likedBy(FIX, "p1", "z")).toBe(false);
});
test("repliesTo oldest-first", () => {
  expect(repliesTo(FIX, "p1").map((e) => e.id)).toEqual(["r1", "r2"]);
});
test("repostsFor", () => {
  expect(repostsFor(FIX, "p1").map((e) => e.id)).toEqual(["rp1"]);
});
test("topLevelPosts excludes replies, newest-first", () => {
  expect(topLevelPosts(FIX).map((e) => e.id)).toEqual(["p1"]);
});
```

- [ ] **Step 2: Run — fail**

Run: `bun test js/chirp/interactions.test.js`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement** (`js/chirp/interactions.js`)

```js
// Pure derivation of interaction state from a flat event list. No DOM /
// storage / network — bun-testable. The caller passes all known events
// (e.g. [...knownEvents.values()]); these helpers filter/aggregate.

export function likesFor(events, postId) {
  const authors = new Set();
  for (const e of events) if (e.kind === "like" && e.target === postId) authors.add(e.author);
  return [...authors];
}

export function likedBy(events, postId, pubkey) {
  return events.some((e) => e.kind === "like" && e.target === postId && e.author === pubkey);
}

export function repostsFor(events, postId) {
  return events.filter((e) => e.kind === "repost" && e.target === postId);
}

export function repliesTo(events, postId) {
  return events
    .filter((e) => e.kind === "post" && e.replyTo === postId)
    .sort((a, b) => a.ts - b.ts);
}

export function topLevelPosts(events) {
  return events
    .filter((e) => e.kind === "post" && !e.replyTo)
    .sort((a, b) => b.ts - a.ts);
}
```

- [ ] **Step 4: Run — pass; gates**

Run: `bun test js/chirp/interactions.test.js && bunx tsc -p jsconfig.json && bun run lint && bun run format:check`
Expected: PASS + clean.

- [ ] **Step 5: Commit**

```bash
git add js/chirp/interactions.js js/chirp/interactions.test.js
git commit -m "feat(chirp): pure interaction-derivation helpers (likes/replies/reposts)"
```

---

### Task 4: Post action row — Reply · Repost · Like with live counts (`js/apps/chirp/index.js`)

Render an action row under each post; wire Like (toggle + count), and make `onEvent` accept the new kinds so counts update live. Reply/Repost buttons get their handlers in Tasks 5–6 (here they exist + show counts).

**Files:**
- Modify: `js/apps/chirp/index.js`, `js/apps/chirp/style.css`
- Add glyphs: `img/icons/yore/{reply,repost,heart}.svg` (if no existing `px-` fits), `css/icons.css`, rebuild manifest.

**Interfaces:**
- Consumes: `likesFor`, `likedBy`, `repostsFor`, `repliesTo`, `topLevelPosts` from `js/chirp/interactions.js`; `like as netLike` from `js/chirp/net.js`.
- Produces: a `decorate(el, event)` step in `renderPost` that appends the action row, and a `refreshCounts(postId)` that updates an already-rendered row.

- [ ] **Step 1: Pick/confirm glyphs**

Run `grep -nE "px-(reply|repost|heart|retweet|comment|message|share)" css/icons.css` and check `img/icons/pixelarticons/` for `message`, `repeat`, `heart` (`ls img/icons/pixelarticons/ | grep -E "message|repeat|heart|reply|comment"`). Use existing pixelart glyphs if present (e.g. `message`/`comment` for reply, `repeat`/`reload` for repost, `heart` for like). Only draw new ones in `img/icons/yore/` if nothing fits; if you add files, register `px-` classes and run `python3 scripts/build-icon-manifest.py`. **One icon, one meaning** — three visually distinct glyphs.

- [ ] **Step 2: Add the action row to `renderPost`**

Import at top:
```js
import { likesFor, likedBy, repostsFor, repliesTo } from "../../chirp/interactions.js";
import { like as netLike } from "../../chirp/net.js";
```
After building the `text` element in `renderPost`, before `el.append(...)`, build an actions row (use the real glyph classes from Step 1):
```js
    const actions = document.createElement("div");
    actions.className = "chirp-actions";
    const me = current();
    const all = () => [...knownEvents.values()];

    const replyBtn = actionButton("px-message", "reply");
    replyBtn.querySelector(".chirp-action-count").textContent = String(repliesTo(all(), event.id).length);
    replyBtn.addEventListener("click", () => openThread(event)); // Task 5 defines openThread

    const repostBtn = actionButton("px-repeat", "repost");
    repostBtn.querySelector(".chirp-action-count").textContent = String(repostsFor(all(), event.id).length);
    repostBtn.addEventListener("click", () => openRepost(event)); // Task 6 defines openRepost

    const likeBtn = actionButton("px-heart", "like");
    const likers = likesFor(all(), event.id);
    likeBtn.querySelector(".chirp-action-count").textContent = String(likers.length);
    if (me && likedBy(all(), event.id, me.signingPubkey)) likeBtn.classList.add("is-active");
    likeBtn.addEventListener("click", async () => {
      if (me && likedBy([...knownEvents.values()], event.id, me.signingPubkey)) return; // one like
      likeBtn.classList.add("is-active");
      await netLike(event.id, event.author);
    });

    actions.append(replyBtn, repostBtn, likeBtn);
    el.append(head, text, actions);
    return el;
```
Replace the existing `el.append(head, text)` line with the `el.append(head, text, actions)` above. Add the helper inside `create()`:
```js
  function actionButton(glyph, kind) {
    const b = document.createElement("button");
    b.className = `chirp-action chirp-action-${kind}`;
    const ic = document.createElement("span");
    ic.className = `px-icon ${glyph}`;
    const ct = document.createElement("span");
    ct.className = "chirp-action-count";
    b.append(ic, ct);
    return b;
  }
```
Provide temporary no-op stubs for the Task 5/6 openers so Task 4 stands alone (they're replaced in those tasks):
```js
  function openThread(_event) {} // Task 5
  function openRepost(_event) {} // Task 6
```

- [ ] **Step 3: Make `onEvent` accept new kinds + refresh counts live**

Replace the `if (event.kind !== "post") return;` early-out so likes/reposts update counts and replies are tracked:
```js
  function onEvent(event) {
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    if (event.kind === "post" && !event.replyTo) {
      prependToFeed("firehose", event);
      if (followSet.has(event.author)) { /* existing following-feed prepend block */ }
      if (profilePubkey === event.author) { /* existing profile-feed prepend block */ }
    } else if (event.kind === "like" || event.kind === "repost") {
      refreshCounts(event.target);
    } else if (event.kind === "post" && event.replyTo) {
      refreshCounts(event.replyTo); // bump the parent's reply count
      appendReplyIfThreadOpen(event); // Task 5 defines; safe no-op stub until then
    }
    updateStatus();
  }
```
(Keep the existing following/profile prepend blocks; they now only run for top-level posts — replies don't flood the main feeds.) Add:
```js
  function refreshCounts(postId) {
    if (!root || !postId) return;
    const all = [...knownEvents.values()];
    for (const el of root.querySelectorAll(`.chirp-post[data-id="${cssEscape(postId)}"]`)) {
      const r = el.querySelector(".chirp-action-reply .chirp-action-count");
      const rp = el.querySelector(".chirp-action-repost .chirp-action-count");
      const lk = el.querySelector(".chirp-action-like .chirp-action-count");
      if (r) r.textContent = String(repliesTo(all, postId).length);
      if (rp) rp.textContent = String(repostsFor(all, postId).length);
      if (lk) lk.textContent = String(likesFor(all, postId).length);
    }
  }
  function appendReplyIfThreadOpen(_e) {} // replaced in Task 5
  function cssEscape(s) {
    return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, "\\$&");
  }
```

- [ ] **Step 4: Style the action row** — append to `style.css`:
```css
.chirp-actions { display: flex; gap: 16px; margin-top: 6px; }
.chirp-action {
  display: inline-flex; align-items: center; gap: 4px; background: none; border: none;
  padding: 2px 4px; cursor: var(--cursor-pointer); color: rgb(var(--c-fg) / 0.6);
}
.chirp-action:hover { color: rgb(var(--c-fg) / 0.9); }
.chirp-action.is-active { color: rgb(var(--c-accent) / 1); }
.chirp-action .px-icon { width: 16px; height: 16px; }
.chirp-action-count { font-variant-numeric: tabular-nums; min-width: 1ch; }
```

- [ ] **Step 5: Playwright — like increments + persists in counts**

Create `scripts/chirp/verify-interactions-ui.mjs`: open app, post one, click the Like button, assert its count becomes "1" and it gains `.is-active`; assert reply/repost counts render "0"; assert no `#bsod`/pageerror. (Single peer — self-like loops back.) Run with the CHROMIUM_PATH pattern; expect PASS. Look at the screenshot to confirm three distinct glyphs.

- [ ] **Step 6: Gates + commit**

Run: `bunx tsc -p jsconfig.json && bun run lint && bun run format:check && bun test js/`
```bash
git add js/apps/chirp/index.js js/apps/chirp/style.css css/icons.css img/icons/ scripts/chirp/verify-interactions-ui.mjs
git commit -m "feat(chirp): post action row — reply/repost/like with live counts"
```

---

### Task 5: Reply composer + thread view (`js/apps/chirp/index.js`)

Clicking Reply opens a thread view: the parent post, a reply composer, and the replies. Replaces the Task 4 `openThread`/`appendReplyIfThreadOpen` stubs.

**Files:**
- Modify: `js/apps/chirp/index.js`, `js/apps/chirp/template.html`, `js/apps/chirp/style.css`

**Interfaces:**
- Consumes: `reply as netReply` from `js/chirp/net.js`; `repliesTo` from interactions.
- Produces: a `threadPostId` closure var (the open thread, or null); `openThread(event)` renders it into a `data-view="thread"` panel and switches to it; `appendReplyIfThreadOpen(event)` live-appends a reply when its parent's thread is open.

- [ ] **Step 1: Template** — add a thread view panel to `template.html` alongside the other `.chirp-view`s:
```html
    <div class="chirp-view" data-view="thread" hidden>
      <button class="chirp-thread-back">← Back</button>
      <div class="chirp-thread-parent"></div>
      <div class="chirp-reply-composer">
        <textarea class="chirp-reply-text" maxlength="280" placeholder="Post your reply"></textarea>
        <button class="chirp-reply-btn" disabled>Reply</button>
      </div>
      <div class="chirp-feed" data-feed="thread"></div>
    </div>
```
(The thread view is not a tab — it's a transient view reached from a Reply click; the Back button returns to the previous tab.)

- [ ] **Step 2: Implement `openThread` / replies / back**

Replace the Task 4 stubs:
```js
  let threadPostId = null;
  let threadReturnTab = "firehose";

  async function openThread(event) {
    if (!root) return;
    threadPostId = event.id;
    const tabs = root.querySelector("yore-tabs.chirp-tabs");
    threadReturnTab = (tabs && tabs.value) || "firehose";
    for (const v of root.querySelectorAll(".chirp-view")) {
      v.hidden = v.getAttribute("data-view") !== "thread";
    }
    const parent = root.querySelector(".chirp-thread-parent");
    parent.textContent = "";
    parent.append(renderPost(event, nameForAuthor(event.author)));
    const feed = root.querySelector('.chirp-feed[data-feed="thread"]');
    feed.textContent = "";
    for (const r of repliesTo([...knownEvents.values()], event.id)) {
      feed.append(renderPost(r, nameForAuthor(r.author)));
    }
    wireReplyComposer(event);
  }

  function appendReplyIfThreadOpen(event) {
    if (!root || threadPostId !== event.replyTo) return;
    const feed = root.querySelector('.chirp-feed[data-feed="thread"]');
    if (feed) feed.append(renderPost(event, nameForAuthor(event.author)));
  }

  function wireReplyComposer(parentEvent) {
    const ta = root.querySelector(".chirp-reply-text");
    const btn = root.querySelector(".chirp-reply-btn");
    ta.value = "";
    btn.disabled = true;
    ta.oninput = () => (btn.disabled = ta.value.trim().length === 0);
    btn.onclick = async () => {
      const text = ta.value.trim();
      if (!text) return;
      btn.disabled = true;
      try {
        await netReply(text, parentEvent.id, parentEvent.author);
        ta.value = "";
      } catch (e) {
        console.error("[Chirp] reply failed", e);
        btn.disabled = false;
      }
    };
  }
```
Wire the Back button once in `setup()` (after `wireComposer`):
```js
        root.querySelector(".chirp-thread-back").addEventListener("click", () => {
          threadPostId = null;
          const tabs = root.querySelector("yore-tabs.chirp-tabs");
          if (tabs) tabs.value = threadReturnTab;
          for (const v of root.querySelectorAll(".chirp-view")) {
            v.hidden = v.getAttribute("data-view") !== threadReturnTab;
          }
        });
```
Import: `import { reply as netReply } from "../../chirp/net.js";` (add to the net import). Clear `threadPostId = null` in `onQuit`.

- [ ] **Step 3: Style** — append to `style.css`: `.chirp-thread-parent { border-bottom: 2px solid rgb(var(--c-fg) / 0.2); }`, `.chirp-reply-composer { padding: 8px; display: flex; gap: 6px; }`, `.chirp-thread-back { ... cursor: var(--cursor-pointer); }`, and indent thread replies (`[data-feed="thread"] .chirp-post { padding-left: 16px; }`).

- [ ] **Step 4: Playwright** — `scripts/chirp/verify-threads.mjs`: post a parent, click Reply, type a reply, submit; assert it appears in the thread feed and the parent's reply count becomes "1"; click Back → returns to Firehose; no BSOD. Run with CHROMIUM_PATH; screenshot the thread.

- [ ] **Step 5: Gates + commit**

```bash
git add js/apps/chirp/index.js js/apps/chirp/template.html js/apps/chirp/style.css scripts/chirp/verify-threads.mjs
git commit -m "feat(chirp): reply composer + thread view"
```

---

### Task 6: Repost / quote (`js/apps/chirp/index.js`)

Clicking Repost offers a plain repost or a quote (with comment); reposts render in feeds with attribution. Replaces the Task 4 `openRepost` stub.

**Files:**
- Modify: `js/apps/chirp/index.js`, `js/apps/chirp/style.css`

**Interfaces:**
- Consumes: `repost as netRepost` from `js/chirp/net.js`; `promptDialog` from `js/dialog.js`; the original target post from `knownEvents`.
- Produces: `openRepost(event)`; repost rendering in `onEvent`/feeds (a `repost` event renders as a quote card referencing its target).

- [ ] **Step 1: `openRepost` via the OS dialog** (no custom modal needed):
```js
import { promptDialog } from "../../dialog.js";
import { repost as netRepost } from "../../chirp/net.js";

  async function openRepost(event) {
    const comment = await promptDialog("Add a comment (optional) and repost:", {
      title: "Repost",
      okLabel: "Repost",
      defaultValue: "",
    });
    if (comment === null) return; // cancelled
    await netRepost(event.id, event.author, comment.trim());
  }
```

- [ ] **Step 2: Render reposts in the firehose**

In `onEvent`, treat a top-level `repost` like a feed item (it appears in Firehose/Following/Profile of the *reposter*). Add a branch that prepends a repost card; render the target post (from `knownEvents`, if known) inside a quote wrapper:
```js
    } else if (event.kind === "repost") {
      refreshCounts(event.target);
      prependToFeed("firehose", event); // renderPost handles repost shape (below)
      if (followSet.has(event.author)) { /* mirror the following prepend */ }
    }
```
Extend `renderPost` to detect a repost: when `event.kind === "repost"`, render a header line "🔁-glyph {reposter name} reposted" (SVG glyph, not emoji), the optional `event.comment` as the post text, then a nested quote card of the target (`knownEvents.get(event.target)`), or a muted "post unavailable" if not cached. Keep the action row on the repost itself. Factor the quote card into `renderQuoteCard(targetEvent)`.

- [ ] **Step 3: Style** the quote card (`.chirp-quote { border: 1px solid rgb(var(--c-fg) / 0.2); border-radius: 4px; padding: 6px; margin-top: 4px; }`) and the repost header (`.chirp-repost-head { opacity: 0.6; font-size: 0.9em; }`).

- [ ] **Step 4: Playwright** — `scripts/chirp/verify-repost.mjs`: post, click Repost, accept the dialog with a comment, assert a repost card with the quote appears and the target's repost count is "1"; no BSOD. (The OS prompt dialog renders as `dialog.yore-dialog` — fill its input + click OK.) Screenshot.

- [ ] **Step 5: Gates + commit**

```bash
git add js/apps/chirp/index.js js/apps/chirp/style.css scripts/chirp/verify-repost.mjs
git commit -m "feat(chirp): repost + quote rendering"
```

---

### Task 7: @-mentions — linkify + autocomplete (`js/apps/chirp/index.js`)

Linkify `@handle` in rendered posts (click → that profile) and add a composer autocomplete from the roster + follows. Delivery already routes via `mentionTargets` in `net.js` (Task 2).

**Files:**
- Modify: `js/apps/chirp/index.js`, `js/apps/chirp/style.css`
- Possibly create: a body-mounted popover sheet (global-adopt its CSS, per the floater exception).

**Interfaces:**
- Consumes: `parseMentions` from protocol; `resolveMention`/`getRoster` from net; `getFollows` from lists.
- Produces: `linkifyText(container, text)` (replaces `text.textContent = …` in `renderPost`), and a mention-autocomplete attached to composer + reply textareas.

- [ ] **Step 1: Linkify** — replace the plain `text.textContent = event.text` in `renderPost` with a tokenizer that walks the string and emits text nodes + `<span class="chirp-link chirp-mention" data-pk="…">@handle</span>` for mentions (resolve via `resolveMention`; if unresolved, still style it but no link) and `<span class="chirp-link chirp-hashtag" data-tag="…">#tag</span>` for hashtags (Task 8 wires the hashtag click; here just render the span). Mention click → `openProfile(pk, handle)`. Build this as `linkifyInto(el, text)` using `parseMentions`/`parseHashtags` offsets or a single combined regex; **escape via `textContent` on text nodes** (never innerHTML with user text).

- [ ] **Step 2: Autocomplete** — on the composer textarea, when the user types `@` + chars, show a small popover listing matching screen names (from `getRoster()` + `getFollows()`, deduped, prefix-matched, case-insensitive, max ~6). Arrow/enter/click to insert `@<screenName> `. Mount the popover in `document.body` (it's a floater), position near the caret, adopt its CSS globally (`document.adoptedStyleSheets.push(sheet)`), and **tear it down in `onQuit`** (track it in `cleanups`). Reference pattern (do not import): `js/apps/buzz/popover.js` mention autocomplete.

- [ ] **Step 3: Style** mentions/hashtags (`.chirp-link { color: rgb(var(--c-accent) / 1); cursor: var(--cursor-pointer); }`) and the popover (`.chirp-mention-pop { position: absolute; background: var(--bg-window); border: 1px solid …; z-index: 10000; }` — global sheet).

- [ ] **Step 4: Playwright** — `scripts/chirp/verify-mentions.mjs`: post text containing `@bob`; assert it renders a `.chirp-mention` span; (autocomplete) type `@` into the composer after seeding a roster entry, assert the popover lists the name and selecting inserts it. No BSOD. Screenshot.

- [ ] **Step 5: Gates + commit**

```bash
git add js/apps/chirp/index.js js/apps/chirp/style.css scripts/chirp/verify-mentions.mjs
git commit -m "feat(chirp): @-mention linkify + composer autocomplete"
```

---

### Task 8: Hashtags — linkify + filter view (`js/apps/chirp/index.js`)

`#tag` (already rendered as a span in Task 7) becomes clickable → a filtered view over locally-cached events containing that tag.

**Files:**
- Modify: `js/apps/chirp/index.js`, `js/apps/chirp/template.html`, `js/apps/chirp/style.css`

**Interfaces:**
- Consumes: `parseHashtags` from protocol; `knownEvents`.
- Produces: `openHashtag(tag)` rendering a `data-view="hashtag"` panel; hashtag-span click handler.

- [ ] **Step 1: Template** — add a hashtag view panel (header `#<tag>`, a Back button, a `data-feed="hashtag"` feed), mirroring the thread view's transient-view pattern (not a tab).

- [ ] **Step 2: Implement** `openHashtag(tag)`: switch to the hashtag view, set the header, and render `topLevelPosts([...knownEvents.values()])` filtered to those whose `parseHashtags(text)` includes `tag`, newest-first. Wire the `.chirp-hashtag` span click (delegate from `renderPost` or a root-level listener walking `e.composedPath()`) to `openHashtag(el.dataset.tag)`. Honest scope: this filters **cached** events only (no search/relay) — add a `yore-empty` "No cached posts with #tag yet."

- [ ] **Step 3: Style** + Back button (reuse the thread-view back pattern; factor a shared `showTransientView(name, returnTab)` if it reduces duplication — but don't over-abstract two call sites unless clean).

- [ ] **Step 4: Playwright** — `scripts/chirp/verify-hashtags.mjs`: post "hello #p2p"; click the `#p2p` span; assert the hashtag view shows that post and the header reads `#p2p`; Back returns. No BSOD. Screenshot.

- [ ] **Step 5: Gates + commit**

```bash
git add js/apps/chirp/index.js js/apps/chirp/template.html js/apps/chirp/style.css scripts/chirp/verify-hashtags.mjs
git commit -m "feat(chirp): hashtag linkify + filter view"
```

---

### Task 9: Full verification, screenshots, PR update

**Files:** `.screenshots/<branch>/chirp-thread.{png,md}`, `chirp-actions.{png,md}`, `chirp-hashtag.{png,md}`.

- [ ] **Step 1: All four gates** — `bun run lint && bun run format:check && bun run typecheck && bun test` — green (zero lint warnings).
- [ ] **Step 2: Re-run every Phase-1 + Phase-2 harness** (with CHROMIUM_PATH) to confirm no regressions: verify-firehose, verify-following, verify-scheme, verify-interactions, verify-interactions-ui, verify-threads, verify-repost, verify-mentions, verify-hashtags. All PASS, no BSOD.
- [ ] **Step 3: Capture committed screenshots** (action row with counts, a thread, a hashtag view) into `.screenshots/<branch>/` with mandatory sidecar `.md` files (per CLAUDE.md convention).
- [ ] **Step 4: `SendUserFile`** the new screenshots.
- [ ] **Step 5:** Commit screenshots; **push**. If Phase 1's PR #256 is still open on this branch, these commits extend it — update the PR body with a "Phase 2" section + the new inline `blob/<sha>?raw=true` images. If Phase 1 merged, open a new PR (`feat(chirp): interactions — replies, likes, reposts, mentions, hashtags (Phase 2)`) with the standard footer. Note in the body that true multi-peer push (reply/like reaching an offline-from-you author's host) is verified on the **PR preview deploy**, not the sandbox.

---

## Self-Review

**Spec coverage (Phase 2 scope):**
- §4 reply (`replyTo`), repost, like kinds + mention/hashtag parsing → Task 1. ✓
- §3 `eventPush` targeted delivery → Task 2. ✓
- §6 post action row (Reply/Repost/Like + counts) → Task 4; thread view → Task 5; quote/repost → Task 6; @-mention linkify+autocomplete → Task 7; hashtag linkify+filter → Task 8. ✓
- §11 bun tests (protocol kinds + parsers, interactions helpers) + Playwright per feature + screenshots + gates → Tasks 1,3 + 4–9. ✓
- Derivation isolated as a pure bun-tested module (interactions.js) → Task 3. ✓

**Explicitly deferred (Phase 3, not gaps):** images/media, Notifications tab, tray icon, blocking. Phase 2 *delivers* interaction events to a target's host (eventPush) but renders them inline — no Notifications surface here.

**Placeholder scan:** No TBD/TODO. Stub functions (`openThread`/`openRepost`/`appendReplyIfThreadOpen`) are introduced in Task 4 and explicitly *replaced* in Tasks 5/6 — each task names the replacement, so a reviewer reading tasks in order sees real implementations land. Several steps end with "confirm the real glyph/dialog/popover API and adapt" — these target the few surfaces not read verbatim (existing pixelart glyph names, `promptDialog`'s exact return contract, the Buzz popover pattern), each with the exact grep/reference. They are verification steps, not placeholders.

**Type/name consistency:** `EVENT_KINDS.{POST,REPOST,LIKE}` used consistently across protocol/net/interactions. `likesFor/likedBy/repostsFor/repliesTo/topLevelPosts` signatures match between interactions.js (Task 3) and every consumer (Tasks 4–8). `eventPush`/`reply`/`like`/`repost`/`resolveMention` defined in Task 2 and consumed by name in Tasks 4–7. `openThread`/`openRepost`/`openHashtag`/`refreshCounts`/`appendReplyIfThreadOpen`/`renderQuoteCard`/`linkifyInto` names are consistent across the index.js tasks. `now().getTime()` (numeric ts) used in every new event builder (the Phase-1 Critical that must not recur).
