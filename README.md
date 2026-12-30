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

## Run it

Yore runs in a browser, as a native macOS desktop, as standalone Mac apps,
and on the iOS Simulator. Every host uses the same shell, apps and toolkit.

| Host | Status | Needs |
|---|---|---|
| [Browser](#browser) | Supported | Bun and a modern browser |
| [macOS native desktop](#macos-native-desktop) | In development | Apple Silicon, the Skia and SDL caches |
| [Standalone Mac app](#standalone-mac-app) | In development | The native setup and a Skia FFI library |
| [Standalone app, AOT](#standalone-mac-app) | Experimental | The above and the [fork Bun](vendor/bun/README.md) |
| [Packaged desktop](#packaged-desktop) | In development | The native setup and WebRTC |
| [Single executable](#single-executable) | Experimental | The above and a fork-Bun template with the natives linked in |
| [iOS Simulator](#ios) | Experimental | Xcode, iOS builds of the Bun and WebKit forks |
| [iOS device](#ios) | Experimental, never run | The above, a device and a signing identity |

The native hosts need a one-time setup with some long builds (Skia, and the
fork Bun at about half an hour). The
[native desktop manual](docs/native-desktop-manual.md) has every step. The
caches need roughly 20–40 GB, all outside the checkout; the manual lists
[where they are](docs/native-desktop-manual.md#disk-space). The commands below
assume that setup is done.

### Browser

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

### macOS native desktop

The whole desktop in a macOS window, drawn by Skia on Metal, with source
loaded straight from the checkout. It needs Apple Silicon, the Xcode
command-line tools, CMake, Ninja, and the Skia and SDL caches
([first setup](docs/native-desktop-manual.md#first-setup)). WebRTC and ANGLE
are optional.

```sh
bun run native:desktop
bun run native:desktop --app calc   # open an app at startup
```

If a cache is missing, the launcher names it and the command that builds it,
then stops without building or changing anything. Native app and service
coverage is still growing.

### Standalone Mac app

One app, such as Calc or Glyphs, as its own `.app` with a Bun-compiled
executable. It needs the native setup and a Skia FFI library built from this
checkout ([steps](docs/native-desktop-manual.md#standalone-mac-apps)).

```sh
bun scripts/native/scriptc/standalone/build-app.ts calc --bun --version 0.1.0 \
  --library <ffi dir>/libyore-skia.dylib --bundle <out>/Calc.app <work dir>
open <out>/Calc.app
```

`--aot` compiles the app to machine code ahead of time. `--loop appkit` makes
it sleep in AppKit's run loop instead of polling. Both need the
[codebutler/bun fork](vendor/bun/README.md): run the script with
`"$(vendor/bun/build.sh)"` instead of `bun`. The first `--bun` build also
needs Yoga's source archive once (`--yoga-source <archive>`); the error
message says where to get it.

### Packaged desktop

The whole desktop as a relocatable `Yore.app` with a compiled executable:

```sh
bun run native:package --library <ffi dir>/libyore-skia.dylib --output <out>/Yore.app
open <out>/Yore.app
```

See [packaging the native desktop](docs/native-desktop-packaging.md) for the
FFI build, signing and the smoke test.

### Single executable

Calc, or the whole desktop, as one signed macOS file. There are no dylibs, no
`.app` folder and no resources beside it. The natives (Skia, SDL, Yoga,
WebRTC, ANGLE and the Rust core) are linked into a
[fork Bun](vendor/bun/README.md) runtime, the "template". The build appends
the program and every resource to that runtime. bun:ffi finds the natives
in the executable itself, and the resources are read from Bun's embedded
filesystem.

```sh
# Once: the natives and the template (a release relink of the fork, ~1 h).
scripts/native/bun-single-file/build-template.sh --out <natives> --skia <skia> --skia-out <skia out> \
  --sdl-source <SDL3> --yoga-source <Yoga> --rtc <build-rtc cache> --angle <angle work dir> \
  --bun <codebutler/bun checkout> --bun-build <its release build dir>
T=<natives>/template
"$T" scripts/native/scriptc/standalone/build-app.ts calc --bun --version 0.1.0 \
  --single "$T" --output <out>/Calc --sign - <work dir>
"$T" scripts/native/scriptc/standalone/build-single-desktop.ts --template "$T" \
  --output <out>/Yore --sign - <work dir>
<out>/Yore --profile <directory>   # or --app calc
```

`--sign` takes a codesign identity, or `-` for ad hoc. Either way the file is
signed with the hardened runtime and the desktop's entitlements, and carries
an embedded `Info.plist` with the bundle ID and the camera and microphone
prompts. Check a build with `scripts/native/bun-single-file/acceptance.sh`.
It verifies the signature and `otool -L`, then runs the file alone in an
empty directory, with every write outside a fresh profile denied. It also
looks for `/Users/` paths.

### iOS

A single app or the whole desktop on the iOS Simulator. It is a Bun
executable compiled ahead of time into an iOS Bun template, with no web
views. It needs Xcode, iOS builds of the codebutler Bun and WebKit forks, and
Yore's natives linked into the template. The
[manual's iOS section](docs/native-desktop-manual.md#ios) covers that chain.

```sh
BUN=<macOS build of the fork Bun>
export YORE_SKIA_FFI_LIBRARY=<ffi dir>/libyore-skia.dylib   # draws the app icon
"$BUN" scripts/native/scriptc/standalone/build-app.ts calc --bun --aot --version 0.1.0 \
  --ios-sim <template> --bundle <out>/Calc.app <work dir>
"$BUN" scripts/native/scriptc/standalone/build-ios-desktop.ts --version 0.1.0 \
  --ios-sim <template> --bundle <out>/Yore.app <work dir>
```

A template is linked once and reused by every iOS build, so it can fall
behind the checkout. `build-natives.sh` writes `template.stamp.json` beside
it: the commit and a hash of each native source it was linked from. Both
build scripts compare that stamp with the checkout first. If the native
sources differ, they stop, list the files and name the relink command.
`--allow-stale-template` builds anyway and prints the same list. Check a
template by hand with
`bun scripts/native/bun-ios/template-stamp.ts check <template>`.

The bundle's app icon is the app's glyph (the desktop's is the computer) on
a full-bleed tile, compiled by Xcode's `actool` into an asset catalog. Most
glyphs are SVG, which the build draws with a macOS Skia FFI library: the one
the Mac builds use, named by `YORE_SKIA_FFI_LIBRARY` or `--icon-library`.
Without one the bundle has no icon, and the build says so.

Install and launch with CoreSimulator's own `simctl`. On Xcode 27.3,
`xcrun simctl` can stall while it sets up Xcode first.

```sh
simctl=/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl
"$simctl" list devices booted                  # pick a <udid>
"$simctl" install <udid> <out>/Calc.app
"$simctl" launch --console-pty <udid> computer.yore.calc   # the desktop: computer.yore.desktop
```

Yore has not run on a real iPhone or iPad yet. `--ios <template>` builds a
device executable, and `--sign <identity>` signs the bundle. No script embeds
a provisioning profile, and nothing has been installed on a device.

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

## License

Yore is released under the [MIT License](LICENSE). Third-party engines,
libraries, fonts, and artwork remain under their respective licenses as noted
above.
