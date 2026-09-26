# Chirp — design

**Status:** superseded for networking + identity crypto by
[`2026-07-24-chirp-nostr-ndk-design.md`](./2026-07-24-chirp-nostr-ndk-design.md)
(Nostr/NDK client). UI/tab ideas below still informative; mesh feed, Ed25519
events, and peer “be a relay” are no longer the plan.
**Date:** 2026-06-21
**App id:** `chirp` · **Scheme:** `chirp:` · **Category:** `internet`

A Twitter-like microblog built on pc's existing P2P stack. Your desktop hosts
your own feed: identity is your `sdk/system/identity.js` keypair, and every post is a
signed event keyed by your pubkey (the Nostr data model, reusing pc's crypto).
Two feeds — a global **Firehose** and a **Following** filter — plus replies,
likes, reposts/quotes, @-mentions, images, hashtags, notifications with a tray
icon, and blocking.

## 1. Why this shape (research grounding)

A pure in-browser WebRTC mesh **cannot** guarantee delivery of posts made while
nobody who holds them is online — confirmed by how Nostr and Twister solved it.
Nostr added always-on **relays** (store-and-forward) precisely because a mesh
can't decouple availability from the author's online status. Trystero itself
uses Nostr only as a *signaling* strategy (WebRTC matchmaking), not as a data
store.

Chirp accepts that limit for v1 and copes with a **two-tier model**: live
broadcast for "now" + self-hosted fetch for "history + catch-up." An always-on
**aggregating relay** (the Nostr answer) is documented as a future enhancement
(§9), designed-for but not built.

## 2. Architecture spine

- **App:** `apps/chirp/` — `index.js` (factory `create()`), `manifest.js`,
  `template.html`, `style.css`. Single cached **singleton** yore-window.
- **Service (hoisted, importable):** `js/chirp/` — own Trystero room, protocol,
  storage, lists, media. Mirrors how `sdk/system/web/internal/`, `sdk/system/neighbors/internal/`, and `sdk/net/chat/internal/`
  are independent services sharing the one Trystero singleton ("same singleton,
  separate room"). No cross-app imports; cross-app launch (e.g. open a profile)
  goes through `loadAppModule` / `chirp:` scheme dispatch.
- **Identity/profile:** reuses `identity.js` — `pubkey` (Ed25519 public key hex,
  the ground-truth identity), `screenName` (display), `profile` (bio text).
  Chirp adds nothing to the identity record.

## 3. Two-tier networking

Dedicated Trystero room **`yore-feed`**, joined via `ensureOnline()` +
`getTrystero()` (never roll our own probe/TURN — central proxy handles it).

### Live tier — push, no polling
On post, broadcast the signed event into `yore-feed`. Online peers receive it
immediately:
- **Firehose** = every broadcast received (minus blocked authors).
- **Following (live)** = the same stream filtered to followed pubkeys.

Reuses Buzz's `sign` / `verify` / `newMsgId` helpers. While online, follows are
real-time with zero polling — posts come to you.

### Durable tier — fetch
Every event is also written to your local durable store and served on request:
- **Presence roster:** `hello { pubkey, screenName, serving }` on join +
  heartbeat (net-web's roster shape) → directory of reachable authors.
- **Backfill:** targeted request/response `feedReq(pubkey, sinceTs)` →
  `feedResp(events[])`. On (re)connect, a follower issues **one** `feedReq` per
  followed host to fill the gap since last seen, then returns to live
  broadcasts. **Polling exists only here** — a one-shot catch-up, never a steady
  drip.
- **Targeted event push:** `eventPush(pubkey, event)` delivers a single signed
  event directly to one author's host (not the broadcast room) — used for
  replies, @mentions, likes, and reposts that target a specific user, so the
  event reaches and persists on that user's host even when they aren't currently
  in `yore-feed`. The host verifies the signature, checks its blocklist, then
  stores it (driving that user's Notifications).

### Media transfer
The live event carries a media **reference only** (never the bytes — WebRTC /
Trystero message-size limits). Recipients fetch bytes on demand via
`mediaReq(pubkey, hash)` → `mediaResp` (chunked if needed, modeled on
net-fs / Wire transfer), then cache the blob locally.

## 4. Data model — signed events

One signed envelope, discriminated by `kind` (Nostr-style):

```
{ id, kind, author, ts, sig, ...body }

  author : poster's Ed25519 pubkey (hex)
  ts     : wall-clock from sdk/std/time.js now()
  id     : hash of the canonical body (stable, content-addressed)
  sig    : Ed25519 signature over the canonical body → tamper-evident
           as events propagate hand-to-hand

kind "post"   → { text, replyTo?: id, media?: { hash, mime, w, h } }
                  replyTo set  → it's a reply (threads)
                  media set    → image attached (bytes fetched separately)
kind "repost" → { target: id, comment?: text }   comment set → quote-post
kind "like"   → { target: id }
```

- **Canonicalization, id, and sign/verify live in `protocol.js`** as pure
  functions (no DOM/storage at import) so they are `bun test`-able.
- **@-mentions & #hashtags** are parsed from `text` in `protocol.js`.
  - `@screenName` resolves to a pubkey against the **roster + your follows**
    (borrows Buzz's mention autocomplete). On post, the event is additionally
    delivered via `eventPush` (§3) to each mentioned / replied-to author's host
    so they are notified even if not currently online-with-you.
  - `#hashtag` is linkified; clicking filters locally cached events (§6).
- **Inbound events targeting you** (replies to your posts, @mentions, likes,
  reposts of your posts) are pushed to your host and stored with your data, so a
  post's reply thread and counts live alongside the post and drive Notifications.

## 5. Storage

- **Your events + profile snapshot + media blobs** → durable local store,
  IndexedDB via the net-web KV pattern, namespaced `chirp:`. Served on `feedReq`
  / `mediaReq`.
- **Follows** → `/Home/Library/Chirp/follows.json` — `[{ pubkey, screenName }]`.
- **Blocks** → `/Home/Library/Chirp/blocks.json` — `[{ pubkey, screenName }]`.
- **Seen-events cache** → IndexedDB, so Firehose history + Following render
  instantly on reload and offline. **Bounded** (count cap / ring buffer); what
  gets evicted is `log()`ged, never silently dropped.
- Profile text/name come from `identity.js`; Chirp stores no separate profile
  record beyond what it serves.

## 6. UI

Single yore-window, `yore-tabs`: **Firehose · Following · Notifications · Profile**.
All chrome follows pc conventions: SVG `px-*` glyphs only (no emoji/text
glyphs), `.is-selected` for selection, theme tokens for color, VT323 inherited,
`sdk/std/time.js` for relative times, `:host([mobile])` for mobile. Window mounts via
`mountWindow` with explicit `width`/`height` and `styles: [importCss(...)]`
(shadow-isolated; body queried through `root`).

- **Composer** (top of Firehose/Following): text area + char count + **attach
  image** button (pick from VFS via `file-picker`, or drag/drop; downscaled +
  recompressed at attach time, max dimension ~1600px) + **Chirp** button.
- **Post row:** avatar glyph + screen name + short-pubkey + relative time; text
  with linkified `@mentions` and `#hashtags`; attached image (fetched via
  `mediaReq`, cached); action row **Reply · Repost/Quote · Like (count)**.
- **Thread view:** click a post → parent + replies (replies fetched from the
  author's host if not cached).
- **Profile view:** screen name, bio, pubkey, **Follow/Unfollow** + **Block**,
  and that author's posts. Reached by clicking any name; also via
  `chirp:user?pk=<hex>` through `url-schemes.js`.
- **Hashtag view:** clicking `#tag` filters the **locally cached** events
  (Firehose history + follows) — see Constraints.
- **Notifications tab:** replies, @mentions, likes, and reposts that target you.

## 7. Tray icon & notifications

- A **Chirp tray icon** (`shell/taskbar/tray.js`) badges / flashes on a new
  inbound notification while the window is hidden or backgrounded; click opens
  Chirp on the Notifications tab.
- Tray icon is **app-owned** — it keeps Chirp "running" per the app model and is
  removed in `onQuit()` (not `hide()`).

## 8. Blocking

- Block a pubkey → appended to `blocks.json`.
- Applied as a filter everywhere: Firehose, Following, Notifications, and
  hashtag views all drop blocked authors; inbound pushes from blocked pubkeys
  are rejected (verify sig → check blocklist).
- **Honest constraint:** the Firehose is public, so blocking is **client-side
  mute + refuse-their-pushes**, not true exclusion — a blocked user can still
  receive your public posts off the wire. Documented in-app where relevant.

## 9. Known constraints & future enhancements

**Constraints (inherent, from §1):**
- **No offline-from-everyone delivery.** A post is reachable only while its
  author — or some peer who cached it — is online. This is the unavoidable
  in-browser mesh limit.
- **No global username uniqueness.** pubkey is ground truth; `@screenName` is a
  display convenience resolved against roster + follows and can be ambiguous or
  spoofed. (Twister used a blockchain registry; Chirp deliberately does not.)
- **Hashtag and Notifications scope is local.** With no search and no relay,
  `#tag` shows only matching posts you have already seen, and Notifications
  reflect pushes that reached your host.

**Future enhancements (not in v1):**
- **Relays for offline delivery (the Nostr answer).** A "be a relay" toggle: a
  volunteer always-on-ish peer aggregates and re-serves everyone's *signed*
  events in `yore-feed`. Signatures mean a relay cannot forge content. This gives
  real offline catch-up and is the natural next step; the signed-event model and
  request/response protocol are designed to accommodate it without a rewrite.
- Global hashtag/text **search** (depends on relays/indexing).
- Media beyond images (video/audio), richer profiles (avatars), lists, mute
  vs. block nuance.

## 10. Modules

```
js/chirp/                  service (hoisted, importable; leaf where possible)
  protocol.js   room name, kinds, canonicalization, id + sign/verify,
                @mention/#hashtag parsing — pure, bun-tested
  net.js        join yore-feed, broadcast, eventPush, feedReq/feedResp,
                mediaReq/mediaResp, presence roster
  store.js      durable events + media blobs + bounded seen-cache (IndexedDB)
  lists.js      follows.json + blocks.json read/write + filters
  media.js      downscale/recompress, content hash, chunked fetch/serve
apps/chirp/
  index.js      factory create() → { show, hide, isVisible, onQuit, openFile? }
  manifest.js   label "Chirp", kind "app", category "internet", icon px-<bird>
  template.html
  style.css
```

- Registry: lazy `() => import('./index.js')` thunk in `app-registry.js`.
- Icon: draw a bird glyph in `img/icons/yore/`, register a `px-` class in
  `css/icons.css`, rebuild the manifest
  (`python3 scripts/build-icon-manifest.py`).
- Scheme: `chirp:` implicitly claimed; handle `chirp:user?pk=<hex>` (open
  profile) via `url-schemes.js`.

## 11. Testing

- **bun test** (`js/chirp/protocol.test.js`): canonicalization + id stability,
  sign/verify round-trip, @mention and #hashtag parsing. Pure — no DOM /
  IndexedDB / network at module import.
- **Playwright (headless Chromium, `--no-sandbox`):** compose → broadcast →
  render; follow/unfollow changes the Following filter; reply builds a thread;
  like increments count; mention linkifies; image attach → downscale → fetch →
  render; `#tag` filters cached events; block hides an author and rejects their
  push; tray badges on an inbound mention.
- **PR preview deploy:** true multi-peer broadcast, backfill, and media transfer
  (the locked-down sandbox can't run real relays/peers).
- **Screenshots:** before/after into `.screenshots/<branch>/` with mandatory
  sidecar `.md` files; surfaced via `SendUserFile` and embedded in the PR body
  per the project's screenshot convention.
- All four CI gates green before PR: `bun run lint && bun run format:check &&
  bun run typecheck && bun test`.
