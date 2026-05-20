# PC

Entirely vibe-coded with [Claude Code](https://claude.com/claude-code).

A desktop operating system that runs entirely in your browser. Open
windows, drag them around, run apps, play games, chat with friends over
WebRTC, paint pictures, edit documents, listen to music — all of it in
a single static page with no backend.

It's built as a single-page app of vanilla ES modules. No bundler, no
build step, no framework, no test runner. You serve the directory and
reload to see changes.

## Running it

```
python3 dev-server.py 8000
```

Then open <http://localhost:8000>. The bundled `dev-server.py` is a
thin wrapper around Python's `http.server` that disables HTTP caching,
which matters because ES module imports cache hard enough that a normal
reload won't refetch them. Don't use `python3 -m http.server` directly.

Any other static host works too (the production site is just these
files uploaded to a CDN). Network features (Buddies, file sharing,
shared paint sessions) need WebRTC, which means HTTPS in production.

## What's in it

A `cb-desktop` with snap-to-grid icons, a `cb-taskbar`, a `cb-dock`,
draggable `cb-window`s, dialogs, tooltips, context menus — all custom
elements, none of them browser-native.

**Apps** (open in windows):

- *Internet* — Browser, Buddies (chat + presence), Mail
- *Media* — Amp, Cam, Groove, Flick
- *Work* — Write, Sheet, Notes, Paint
- *Tools* — Calc, Clock, Calendar, Cards, Monitor, PC (Filer)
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
index.html          single entry — mounts <cb-desktop>, loads js/main.js
dev-server.py       no-cache static server for local development
js/
  app-registry.js   single source of truth for every launchable thing
  main.js           boot
  apps/<name>/      one folder per app
  vfs/              virtual filesystem (mount table at js/vfs/index.js)
  network/          Trystero wrapper + dial-up modal
  windows.js        cb-window primitive + layout
  dialog.js         alertDialog / confirmDialog / customDialog
  tooltip.js        delegated tooltip manager
  menu.js           context menus
templates/<name>.html   per-app window template, fetched at runtime
css/cb-<name>.css       per-app styles, scoped via @scope
img/icons/              pixelarticons (primary), hackernoon, noun-project
vendor/                 checked-in third-party builds (doom, trystero, clipart)
content/, music/, movies/, notes/, pages/, soundfonts/
                        static content served as-is
```

Apps are lazy. Registry entries are `() => import(...)` thunks; an app's
module is only fetched the first time you launch it. App registration,
file-type handlers, dock/menu/taskbar listings, and the Apps folder
listings all read from `js/app-registry.js` — nothing about an app is
hard-coded outside its own folder.

The VFS mount table lives in `js/vfs/index.js`. `/Home` is the only
writable mount (IndexedDB-backed); `/Apps`, `/System`, `/Network` are
synthesized read-only listings.

## Networking

Peer-to-peer over WebRTC via [Trystero](https://github.com/dmotz/trystero),
vendored under `vendor/trystero/`. Apps call `await ensureOnline()` then
`getTrystero().joinRoom(...)` — the central proxy in `js/network/index.js`
adds shared TURN config and opens the dial-up modal when offline. There
is no central server; rooms are joined via BitTorrent trackers.

Network-visible identifiers (room names, chat topics, peer ids) are
prefixed `cb` rather than the project name.

## Third-party assets

### The Noun Project (CC BY 3.0)

These icons require visible attribution wherever they're used:

- **Cat** by Lisa Krymova — `img/icons/noun-project/cat.svg`
  <https://thenounproject.com/icon/cat-546160/>
- **Nyan Cat** by Sem Schilder — `img/icons/noun-project/nyan-cat.svg`
  <https://thenounproject.com/icon/nyan-cat-40726/>
- **Spade** by Elizabeth — `img/icons/noun-project/spade.svg`
  <https://thenounproject.com/icon/spade-158788/>
- **Ghost** by Elizabeth — `img/icons/noun-project/ghost.svg`
  <https://thenounproject.com/icon/ghost-154297/>
- **Video** by Ján Slobodník — `img/icons/noun-project/video.svg`
  <https://thenounproject.com/icon/video-801801/>
- **Pixel Pet** by Raúl Inc — `img/icons/noun-project/pixel-pet.svg`
  <https://thenounproject.com/icon/pixel-pet-3907584/>
- **Pencil** by Lisa Krymova — `img/icons/noun-project/pencil.svg`
  <https://thenounproject.com/icon/pencil-645340/>
- **8 Bit Bomb** by NHA — `img/icons/noun-project/8-bit-bomb.svg`
  <https://thenounproject.com/icon/8-bit-bomb-7155385/>
- **Volleyball** by BnB Studio — `img/icons/noun-project/volleyball.svg`
  <https://thenounproject.com/icon/volleyball-7125481/>
- **Spiral** by Magicon — `img/icons/noun-project/spiral.svg`
  <https://thenounproject.com/icon/spiral-226219/>

Original SVGs included embedded attribution text; we strip that for use
as monochrome CSS-mask icons and credit the creators here instead.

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
- **Clipart** — `vendor/clipart/`, see `vendor/clipart/SOURCE.md`

Vendored bundles are reproducible: each `vendor/<name>/` has a `build.sh`
or `build.py` that regenerates its contents. Don't hand-edit the
generated files — re-run the build script.
