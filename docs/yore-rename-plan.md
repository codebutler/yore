# Yore rename plan

Status: **implemented** on `cursor/yore-rename-8c4e` (PR #808). Plan originally landed via PR #794.

Follow-ups still open: GitHub Pages `/pc/` → `/yore/` ops cutover, custom domain `yore.computer`, WASI `cb` import module rename (needs wasm rebuild), Get on YoreNet icon, logo.

The project currently ships as **pc** with wire/DOM prefixes `cb` / `tk`. The
product name is **Yore** / **YoreOS**. This document locks the naming map and
sequences the mechanical rename so it can ship as several reviewable PRs
instead of one unreadable megadiff.

Domain: **`yore.computer`** (Porkbun, ~$18/yr) — canonical public URL.

---

## 1. Locked naming map

### Product / OS

| Name | Role |
| --- | --- |
| **Yore** | Casual product name |
| **YoreOS** | Full OS (browser host today; bare metal later) |
| **YoreDE** | Desktop environment (today’s shell) |
| **YoreUI** | Widget toolkit (`sdk/gui` — replaces `tk-` talk) |
| **YoreFS** | The whole local VFS abstraction (not peer shares) |
| **Yore PC** | Desktop computer icon label |
| **`yore.computer`** | Canonical public site / Pages host target |
| Wire / storage prefix | `yore.*` / `yore-` replacing `cb.*` / `cb-` / `tk-` / loose `pc` |
| Guest mount | `/mnt/pc` → `/mnt/yore` |
| Pages path | `/pc/` → `/yore/` (gh-pages project path) |
| Hostnames | Keep the XP household generator; add **`YORE`** as a device synonym next to `PC` / `BOX` (e.g. `BASEMENT-YORE`) |

### Network surfaces

| Name | Role |
| --- | --- |
| **YoreNet** | The network fabric / “come online” layer |
| **`yore://`** | How you browse YoreNet (peer websites) |
| **Surf** | Browser app that opens `yore://` (app name unchanged) |
| **Network** | UI for peer folders (`/Network`, Filer) — label unchanged |
| **Yore File Protocol (`yfp://`)** | Protocol under Network (remote/peer file access) |
| **YoreLink** | Real-time collab feature **and** protocol (UI renames from “Collab”) |
| App-specific URIs | Stay app-owned (`paint:join?…`, `buzz:…`, `chirp:dm?…`, …) |

### App → protocol (apps keep their names)

| App / surface | Protocol brand | Public scheme / URI |
| --- | --- | --- |
| Surf | YoreNet web | `yore://` (replaces `surf://`) |
| Network (net-fs) | Yore File Protocol | `yfp://` (+ existing `/Network/…` paths) |
| Collab → **YoreLink** | YoreLink | Product UI name; invites keep `<app>:join?…` |
| Buzz | **Yore Chat Protocol** | App URIs stay `buzz:…` |
| Mail | **YorePost** | App URIs / mail APIs stay as today |
| Wire | **YoreWire** | App URIs stay `wire:…` if any |
| Beacon | **YoreNews** | App URIs stay `beacon:…` |
| Chirp | **Nostr** (external) | Keep `nostr:` / `chirp:` — do not invent a Yore overlay on NIP-21 |

Protocol brands show up in help, About, share copy, and wire/`appId` renames.
They do **not** force every deep link onto one mega-scheme.

### Explicitly parked (out of scope for the rename epic)

| Item | Notes |
| --- | --- |
| **Get on YoreNet** desktop icon | Add later; exact open target undecided |
| **YoreShare** | Name unused for now (Network + YFP + YoreWire cover the ground) |
| Logo / mark | Later |
| ™ on YoreLink | Skip |

---

## 2. Migration posture

**Clean break** on persisted identity:

- IndexedDB names (`cb-vfs`, `cb-identity`, `cb-chirp`, …) → `yore-*`
- `localStorage` / prefs keys `cb.*` → `yore.*`
- Trystero `appId` / room strings `cb-*` → `yore-*`

Do **not** dual-read old keys unless a later PR explicitly adds a migrator.
Document in release notes: upgrading wipes the old `cb-*` profile (drafts,
identity, shares). Acceptable while the audience is still small.

Crypto salts / HKDF info strings that embed `cb-` (e.g. Buzz invite material)
change with the wire rename — old invites become invalid. Same clean-break
rule; call it out in the Buzz/Mail PRs.

---

## 3. Blast radius (approx., pre-rename)

Rough file counts under `js/` / `sdk/` / root (excluding `vendor/`):

| Pattern | ~files touching it |
| --- | --- |
| `cb.` (bus / prefs) | ~157 |
| `cb-` (DOM, IDB, Trystero, CSS) | ~279 |
| `tk-` | ~44 |
| `cb-window` / `tk-window` | ~240 |
| `surf://` | ~13 |
| `/mnt/pc` | ~31 |

Plus: `index.html` / boot copy, gh-pages workflows, guest WASI sock prefixes,
Help markdown, blog cross-links, CLAUDE.md / AGENTS.md, tests.

This is why the work is **phased** — not one PR.

---

## 4. Phased workstreams

Each phase is one or more PRs. Prefer “finish a layer” over “rename 10% of
everything.” Within a phase, commit per logical unit; run all four CI gates
before push.

### Phase 0 — Land this plan + naming cheat-sheet

- [x] `docs/yore-rename-plan.md` (this file)
- [x] Pointer from `CLAUDE.md` Naming section → this doc

### Phase 1 — Brand shell (user-visible, low risk) ✅

Touch copy and chrome that humans see; leave wire/DOM prefixes alone.

- [x] Document title / boot splash / about strings: pc → Yore / YoreOS
- [x] Desktop computer icon label → **Yore PC**
- [x] Hostname device pool: add `YORE` (`js/net-fs/hostnames.ts`)
- [x] Help / Start menu blurbs that say “pc” as the product
- [x] CLAUDE.md / AGENTS.md Naming: `cb` → `yore`; link this plan
- [x] Screenshots: before/after for desktop + boot if copy is visible

**Done when:** a fresh boot reads as Yore without breaking `cb-*` persistence.

### Phase 2 — DOM / CSS / toolkit prefix (`cb-` / `tk-` → `yore-`) ✅

Largest visual/DOM churn. Keep behavior identical.

- [ ] Window / shell tags and classes: `tk-window` / residual `cb-*` chrome → `yore-*`
      (align with whatever Phase 3c left as the live contract — today windows are
      `.tk-window`; taskbar/desktop still use `cb-*` tag names in places)
- [ ] Shared selectors (`desktop-obstacles`, Playwright harnesses, visual scripts)
- [ ] App shadow styles that hard-code old class prefixes
- [ ] `check-classic-path` / any lint that mentions `cb-window` / `tk-`

**Strategy:** mechanical rename with a small allowlist script (rg + sed in
controlled paths), then `bun run lint && format:check && typecheck && bun test`.
Screenshot a few representative windows (Filer, Surf, Buzz) before/after.

**Done when:** no user-facing DOM contract still requires `cb-` / `tk-` class
names (vendor trees untouched).

### Phase 3 — Persistence + bus + debug flags ✅

- [ ] IDB database names → `yore-*`
- [ ] `localStorage` / identity prefs `cb.*` → `yore.*`
- [ ] Bus topics `cb.*.*` → `yore.*.*`
- [ ] Debug flags (`cb.wine.cursorDebug`, etc.) → `yore.*`
- [ ] Update any in-tree docs that tell Eric to flip `localStorage["cb.…"]`

**Done when:** new profile writes only `yore-*` keys; old `cb-*` ignored.

### Phase 4 — Network wire (`cb-*` Trystero → `yore-*`) ✅

Breaks cross-version peering with anyone still on `cb-*` rooms — ship as one
coordinated cut.

| Subsystem | Today (examples) | Target |
| --- | --- | --- |
| Buzz | `cb-buzz`, `cb-buzz-lobby`, `cb-buzz-room-*` | `yore-buzz`, … |
| Net-fs | `cb-netfs` | `yore-netfs` (protocol brand YFP; room ids still `yore-`) |
| Net-web / Surf | `cb-netweb` | `yore-netweb` |
| Mail | `cb-mail`, `cb-mail-lobby` | `yore-mail`, … |
| Chirp mesh | `cb-chirp`, `cb-feed` | `yore-chirp`, `yore-feed` (Nostr stays Nostr) |
| Beacon | `cb-beacon` | `yore-beacon` |
| Wire | `cb-wire` | `yore-wire` |
| Collab docs | `cb-text`, `cb-board`, `cb-page`, … + `cb-room\|` hash input | `yore-*` |
| Games / shell | `cb-doom`, `cb-chopper`, `cb-shell`, `cb-net-probe` | `yore-*` |

Also:

- [ ] HKDF / PBKDF info strings that embed `cb-`
- [ ] Help text mentioning old room/protocol names
- [ ] Protocol brand copy: Yore Chat Protocol, YorePost, YoreWire, YoreNews, YFP, YoreLink

**Done when:** two fresh builds peer on `yore-*` only.

### Phase 5 — URL schemes + protocol UX ✅

- [ ] Surf: `surf://` → `yore://` everywhere (store, URL bar, help, vLAN DNS
      `*.surf.internal` → something Yore-flavored, e.g. `*.yore.internal`)
- [ ] Net-fs: add `yfp://` parsing/routing where address-bar / Run / scripting
      need it; keep `/Network/<host>/…` as primary UX
- [ ] Collab UI strings “Collab” → **YoreLink**; invite flows still `<app>:join`
- [ ] Drop dual-support for `surf://` (clean break) unless a tiny alias is
      trivial — prefer delete

**Done when:** Surf help and URL bar say `yore://`; Network docs mention YFP;
share dialogs say YoreLink.

### Phase 6 — Paths, deploy, guests ✅ (WASI `cb` module deferred)

- [ ] `/mnt/pc` → `/mnt/yore` (Linux/Wine/DOS docs + guest tooling)
- [ ] WASI / sock prefixes `cb.sock_*` → `yore.sock_*` (**wasm rebuild** where baked in)
- [ ] GitHub Pages: project path `/pc/` → `/yore/`; update
      `deploy.yml` / `pr-preview.yml` comments and any absolute assumptions
- [ ] Repo rename / GitHub project path is a **separate** ops decision (may lag
      code); code should use relative URLs so previews keep working

**Done when:** guests mount `/mnt/yore`; preview URLs under `/yore/` (or
relative) work.

### Phase 7 — Sweep + gates

- [ ] Repo-wide greps for leftover product `pc` / `cb` / `tk` / `surf://` (with
      an allowlist: historical blog posts, vendored trees, this plan’s “today”
      column, npm scope if any)
- [ ] Update visual harness baselines only if class selectors changed
- [ ] Final pass on Help apps + Settings Sharing copy

---

## 5. PR strategy

| PR | Contents |
| --- | --- |
| A | Phase 0 (+ optional CLAUDE.md pointer) |
| B | Phase 1 brand shell |
| C | Phase 2 DOM/CSS (may split shell vs apps if huge) |
| D | Phase 3 persistence/bus |
| E | Phase 4 wire cutover |
| F | Phase 5 schemes + YoreLink UI copy |
| G | Phase 6 paths/deploy/guests (wasm rebuilds may be their own PR) |

Do not open Phase 4 until Phase 3 is merged (or land 3+4 together if you want
one “profile wipe” moment — prefer **one wipe announcement**).

Each PR: four CI gates green; UI PRs get R2 screenshot links (labelled
Markdown links, not `![]()` embeds).

---

## 6. Non-goals

- Renaming individual apps (Surf, Buzz, Mail, Wire, Beacon, Chirp, … stay)
- Building the Get on YoreNet portal / desktop icon
- Designing a logo
- Assigning the unused **YoreShare** name
- Preserving peering with old `cb-*` clients
- Renaming the GitHub repo in the same breath as the first code PR

---

## 7. Open questions (only these remain)

1. **GitHub / Pages ops timing** — when does `codebutler.github.io/pc` become
   `…/yore` (or a custom domain on `yore.computer`)? Code should not block on
   DNS, but Phase 6 needs a chosen target.
2. **Custom domain** — point `yore.computer` at Pages (and eventually drop the
   `/yore/` project path)? Ops follow-up, not a code blocker for Phases 1–5.
3. **Wasm rebuild owners** — list exact artifacts that embed `cb.sock_*` /
   `/mnt/pc` before Phase 6 starts (Terminal WASI, any guest tools ISO).

Everything else on the naming map is decided.

---

## 8. Quick reference (print this)

```
Yore / YoreOS / YoreDE / YoreUI / YoreFS / Yore PC
YoreNet          — fabric
yore:// + Surf   — browse YoreNet
yfp:// + Network — remote files (Yore File Protocol)
YoreLink         — collab (was “Collab”)
Buzz  → Yore Chat Protocol
Mail  → YorePost
Wire  → YoreWire
Beacon→ YoreNews
Chirp → Nostr
prefix: yore.* / yore-
paths:  /mnt/yore , Pages /yore/
host:   BASEMENT-PC still fine; YORE is a device word
parked: Get on YoreNet, YoreShare, logo
```
