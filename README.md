# Yore

Entirely vibe-coded with [Claude Code](https://claude.com/claude-code).

A desktop operating system that runs entirely in your browser. Open
windows, drag them around, run apps, play games, chat with friends over
WebRTC, paint pictures, edit documents, listen to music — all of it in
a single static page with no backend.

It's built as a single-page app of vanilla ES modules. No bundler, no
build step, and no framework. Production serves the source tree directly.

## Running it

```
bun run dev
```

Then open <http://localhost:8000>. Vite is development-only: it serves
the source as native ES modules, transpiles TypeScript on demand, and
hot-restarts a changed app without rebuilding the desktop. It produces
no bundle or generated output, and production does not run `vite build`.

`python3 dev-server.py 8000` remains available when testing the exact
production service-worker transpilation path.

Any other static host works too (the production site is just these
files uploaded to a CDN). Network features (Buddies, file sharing,
shared paint sessions) need WebRTC, which means HTTPS in production.

## What's in it

A `yore-desktop` with snap-to-grid icons, a `yore-taskbar`, draggable
`yore-window`s, dialogs, tooltips, context menus — all custom-shaped
chrome, none of it browser-native.

**Apps** (open in windows):

- *Internet* — Browser, Buddies (chat + presence), Mail
- *Media* — Amp, Cam, Groove, Flick
- *Work* — Write, Sheet, Notes, Paint
- *Tools* — Calc, Clock, Calendar, Cards, Monitor, Yore Computer (Filer)
- *Games* — Solitaire, Hearts, Reversi, Pinball, DOOM, Egg
- *Settings* — Screen Saver, Sharing

**Toys** (full-screen interactive takeovers): Snake, Arkanoid, Chomp,
Invaders, Mines, Walls.

**Wallpapers** (ambient): Matrix, Conway, Snow, Sonar, Mandelbrot,
Turing.

**Screensavers**: Bouncing Logo, Starfield, Pipes, Flying Toasters.

Only one full-screen visual (toy, wallpaper, or saver) runs at a time —
they all share the same canvas behind the windows.

## How it's organized

```
index.html          single entry — mounts <yore-desktop>, loads shell/main.js
vite.config.mts     development-only native-ESM server and app HMR boundary
dev-server.py       production-shaped no-cache static server
js/
  app-registry.js   single source of truth for every launchable thing
  main.js           boot
  apps/<name>/      one folder per app
  vfs/              virtual filesystem (mount table at sdk/system/files.js)
  network/          Trystero wrapper + connect toast / Status window
  windows.js        yore-window primitive + layout
  dialog.js         alertDialog / confirmDialog / customDialog
  tooltip.js        delegated tooltip manager
  menu.js           context menus
templates/<name>.html   per-app window template, fetched at runtime
css/yore-<name>.css       per-app styles, scoped via @scope
img/icons/              pixelarticons (primary), hackernoon, noun-project
img/clipart/            hand-drawn SVG clipart bundle (Write picker)
vendor/                 checked-in third-party builds (doom, trystero, tanstack-table, web-llm)
content/, music/, movies/, notes/, pages/, soundfonts/
                        static content served as-is
```

Apps are lazy. Registry entries are `() => import(...)` thunks; an app's
module is only fetched the first time you launch it. App registration,
file-type handlers, dock/menu/taskbar listings, and the Apps folder
listings all read from `sdk/system/apps.js` — nothing about an app is
hard-coded outside its own folder.

The VFS mount table lives in `sdk/system/files.js`. `/Home` is the only
writable mount (IndexedDB-backed); `/Apps`, `/System`, `/Neighbors` are
synthesized read-only listings.

## Networking

Peer-to-peer over WebRTC via [Trystero](https://github.com/dmotz/trystero),
vendored under `vendor/trystero/`. Apps call `await ensureOnline()` then
`getTrystero().joinRoom(...)` — the central proxy in `sdk/system/yorenet.js`
adds shared TURN config and shows a connect toast when offline. There
is no central server; rooms are joined via BitTorrent trackers.

Network-visible identifiers (room names, chat topics, peer ids) are
prefixed `cb` rather than the project name.

## Third-party assets

### The Noun Project (CC BY 3.0)

Per-icon attribution lives in `img/icons/noun-project/attribution.json`
(creator name + source URL keyed by filename). When you add a new icon
to that folder, add a matching entry — the Glyphs app surfaces missing
entries inline so they're easy to spot.

Original SVGs ship with embedded creator-credit text; we strip that for
clean monochrome mask rendering and lift the attribution out to the
JSON file instead. The Glyphs app shows the credit in its statusbar
whenever a Noun Project tile is selected, satisfying the CC BY 3.0
visible-attribution requirement wherever these icons are surfaced.

### Other bundled assets

- **Pixelarticons** (MIT) — primary icon set, `img/icons/pixelarticons/`
  (v2.1.0 at the root; v1.8.2 backports in `pixelarticons/v1/`)
- **Hackernoon icons** — `img/icons/hackernoon/`
- **Dotto Emoji** by Meritite Union (CC BY-SA 4.0) — `img/icons/dotto/`
  16×16 pixel-art emoji set. <https://github.com/meritite-union/dotto-emoji>
  Redistributed under the same CC BY-SA 4.0 license; see
  `img/icons/dotto/LICENSE`.
- **DOOM shareware WAD** — `vendor/doom/`, see `vendor/doom/SOURCE.md`
- **Trystero** (MIT) — `vendor/trystero/`, see `vendor/trystero/SOURCE.md`
- **Clipart** — `img/clipart/`, see `img/clipart/CREDITS.md`

Vendored bundles are reproducible: each `vendor/<name>/` has a `build.sh`
or `build.py` that regenerates its contents. Don't hand-edit the
generated files — re-run the build script.
