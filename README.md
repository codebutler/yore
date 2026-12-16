# Yore

A personal computer from another timeline.

Yore imagines another way personal computing could have turned out. Write
documents, make art, build your own apps, publish a website from your desktop,
and invite someone over to work on it with you. Classic Mac and Windows
programs share the desktop with a Linux system, a modern browser, and tools
made for Yore.

**[Try it at yore.computer](https://yore.computer/).** The browser edition runs
from a static site. A native macOS host is also in development, using the same
shell, apps, and toolkit.

Vibe-coded with multiple AI models and coding agents, including Claude Code
and Codex, under human direction. The [development blog](blog/) records the
experiments, wrong turns, and discoveries along the way.

## Things to try

- **Make something:** write in Text or Page, work with spreadsheets in Sheet,
  draw pixels in Brush or vectors in Burst, and assemble presentations in Slide.
  Documents share a filesystem, drafts, and version history.
- **Build an app:** Wrench is a visual app builder with Wren code, a debugger,
  live collaboration, and working examples to take apart. Make App gives your
  creation its own icon and Start menu entry. Scribe handles scripts and
  desktop automation.
- **Meet your neighbors:** Buzz provides live chat, Mail delivers YorePost,
  Wire shares files, and YoreLink connects collaborative documents. Browse
  shared folders in Neighbors or keep a folder in step across devices with Sync.
- **Make a little web:** author a site in Spin and serve it from your own
  computer over YoreNet. Surf browses those sites, local documents, and the
  wider web using Gecko. Beacon reads feeds; Chirp connects to Nostr.
- **Cross a few decades:** run classic Windows programs in Wine, Macintosh
  programs in Executor, or whole operating systems in Machines. The Linux app
  and Terminal work with the desktop's files. Guest IRC clients can even join
  Buzz rooms.
- **Explore and play:** browse historical reference works in Omnia, switch map
  editions in Atlas, play DOOM or a Flash game, or open a retro console ROM.
  Amp, Groove, and Cam cover music and media; Butler
  is a local AI assistant that can help operate the desktop.

The desktop has its own windows, menus, dialogs, taskbar, and tray, along with
virtual desktops, animated wallpapers, screensavers, and window effects.
You can make wallpapers, screensavers, and desktop games in Wrench too.
Large content libraries, models, and some engines install on demand.

## Run locally

Use Bun to install development dependencies and start the server:

```sh
bun install
bun run dev
```

Open <http://localhost:8000>. Vite serves native ES modules, transpiles
TypeScript on demand, and updates app windows as you edit. It is a development
tool only: there is no production app bundle or `vite build` step.

To exercise the production service-worker path instead:

```sh
python3 dev-server.py 8000
```

Use this server rather than Python's stock HTTP server: it supplies the cache
and isolation headers the desktop needs. In production, `boot.js` registers
`sw.js`, which transpiles TypeScript on request and provides cross-origin
isolation. The source tree is the deployed site. Use HTTPS when hosting it;
localhost works for development.

For the native macOS development host, follow the
[native setup guide](docs/native-desktop-manual.md), then run
`bun run native:desktop`. It requires Apple Silicon, Bun, and the native
dependencies described there. Native app and service coverage is still growing.

## How it fits together

Yore's apps are TypeScript modules built with **YoreUI**, a shared widget
toolkit. The desktop shell and apps use common services and rendering
contracts, with DOM and Skia renderers and browser and native host adapters.
WebAssembly powers many of the emulators, language runtimes, and media engines.

```text
index.html, boot.js  browser entry and service-worker bootstrap
sw.js               production TypeScript transpilation and isolation
vite.config.mts     development server and app hot reload
dev-server.py       production-shaped local server
apps/<name>/        app manifests, views, state, and help
shell/              desktop startup, app catalog, taskbar, and file manager
sdk/
  std/              pure utilities: signals, time, search, parsing
  gui/              YoreUI widgets, layout, menus, and input policy
  system/           apps, files, documents, audio, identity, and other services
  net/              networking and collaboration objects
  lib/              shells, history, emulator support, and other libraries
  wren/             Wren runtime, language tools, and generated bindings
  platform/         renderers and browser/native host implementations
vendor/             vendored engines and third-party dependencies
img/                icons, cursors, and clipart
blog/               development stories, also readable in Beacon
docs/               designs, setup guides, and implementation notes
scripts/            development tools, checks, and native dependency builds
```

Apps load lazily. Their manifests declare how they appear in the desktop,
which files they open, and which packages they need. The built-in catalog is
assembled in `shell/app-table.ts`; `sdk/system/apps.ts` exposes the shared app
service. Wrench-made apps and scripts can extend the desktop at runtime.

**YoreFS** gives apps a common filesystem. `/Home` holds your documents and app
data, `/Apps` exposes launchers, `/Discs` holds mounted content, and `/Neighbors`
provides access to shared folders. Host folders and running guest systems can
also be mounted. Storage is local to the selected browser or native profile;
sharing and sync are explicit. Document history and drafts are shared services
available to editors, including apps made in Wrench.

## Networking

**YoreNet** connects desktops for presence, chat, mail, file sharing, websites,
and collaboration. It uses WebRTC through vendored Trystero, with Nostr relays
for signaling and STUN/TURN infrastructure for connectivity. Connections can
use a relay when a direct connection is unavailable. New app networking uses
the shared Rooms API in `sdk/net/rooms.ts`.

The static desktop needs no application server, but online features do use
external infrastructure. Chirp publishes to public Nostr relays. Internet
access for Surf and guest programs uses a configurable uplink through Yore's
virtual TCP/IP network. Optional packages and content have download sources of
their own. Local tools and installed content can work offline; live YoreNet
sharing requires the participating computers to be online.

## Development

Read [CLAUDE.md](CLAUDE.md) for the architecture, app model, development loop,
and contribution workflow. Despite its filename, it is the shared repository
guide for all coding agents. [AGENTS.md](AGENTS.md) adds environment notes.

Before pushing, run all four checks:

```sh
bun run lint
bun run format:check
bun run typecheck
bun test
```

The ISO-related tests require `xorriso`. UI changes also need visual
verification with the repository-pinned `bunx agent-browser`; the workflow
and browser setup are documented in [CLAUDE.md](CLAUDE.md).

## Third-party assets

Third-party code, engines, and artwork retain their own licenses and credits.
Consult each dependency's license, source notes, and build or fetch scripts
before changing it. Regenerate vendored output using its documented procedure.

- **The Noun Project (CC BY 3.0):** per-icon creator names and source links live
  in [attribution.json](img/icons/noun-project/attribution.json). Embedded
  credit text is moved into that file when SVGs are prepared for mask rendering.
  Glyphs displays the credits and flags missing entries; add an attribution
  entry whenever adding an icon.
- **Pixelarticons (MIT):** the primary icon set, with a few v1 backports.
  See [source notes](img/icons/pixelarticons/SOURCE.md).
- **Hackernoon icons:** see [source notes](img/icons/hackernoon/SOURCE.md) and
  [license](img/icons/hackernoon/LICENSE).
- **Yoremoji** is Yore’s [16×16 pixel emoji set](img/icons/yore/yoremoji/). See [build notes](fonts/CORE-RENDERER-SOURCE.md) and the [comparison page](emoji.html).
- **Dotto Emoji by Meritite Union (CC BY-SA 4.0):** 16×16 comparison artwork,
  redistributed under the same license. See the
  [bundled license](img/icons/dotto/LICENSE) and
  [original project](https://github.com/meritite-union/dotto-emoji).
- **DOOM shareware WAD:** see [source notes](vendor/doom/SOURCE.md).
- **Trystero:** see [source notes](vendor/trystero/SOURCE.md) and
  [bundled licenses](vendor/trystero/LICENSE).
- **Clipart:** see [credits](img/clipart/CREDITS.md).
