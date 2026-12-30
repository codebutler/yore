# Yore

A personal computer from another timeline.

Yore is a desktop environment with its own window manager, filesystem,
peer-to-peer network, native apps, visual app builder, and integrations for
running classic operating systems and software alongside modern tools.

Try it at [yore.computer](https://yore.computer/). Documentation and the
development blog are published at [docs.yore.computer](https://docs.yore.computer/).
The browser version runs from a static site. macOS, Linux, and iOS hosts run
the same shell, apps, and UI toolkit.

Built with multiple AI models and coding agents, including Claude Code and
Codex, under human direction. The [development blog](https://docs.yore.computer/blog/)
([source](blog/)) documents the experiments, wrong turns, and fixes along the
way.

## Cross-platform UI library (YoreUI)

Yore's desktop shell and built-in apps are written once in TypeScript against
**YoreUI** (`sdk/gui/`), a custom widget and windowing toolkit with signal-based
state and Yoga layout. Apps do not write DOM or CSS directly.

The renderer and host layer (`sdk/platform/`) swap out per platform:

- **Browser:** Renders to the DOM. In production there is no build step —
  `sw.js` transpiles TypeScript on the fly.
- **macOS:** Renders with **Skia** on Metal inside an SDL3 window via Bun FFI.
  Supports running from checkout, packaging as `Yore.app`, building standalone
  single-app `.app` bundles, or compiling to a single signed executable (with
  optional AOT compilation).
- **Linux:** Runs as a native Wayland desktop environment using **Smithay** and
  **Skia**, where each app runs as its own AOT-compiled process integrated with
  D-Bus, PipeWire, CUPS, and FUSE.
- **iOS Simulator (experimental):** AOT-compiled Bun executable rendered with
  Skia, without WebViews.

## Wrench and type-safe Wren

**Wrench** is a built-in visual app builder for Yore. It pairs a Visual
Basic–style form designer and reactive bindings (`Signal`, `Store`, `Record`)
with a live debugger, Test Explorer, and collaborative editing over YoreLink.
Projects save as `.wrench` YAML and package as `.wap` apps that run on YoreUI
across all platforms — including built-in apps like **Mail**, **Calendar**,
**Tasks**, **Calc**, **Clock**, and **Tetris**.

Yore includes a [fork of the Wren VM](https://github.com/codebutler/wren)
compiled to WebAssembly that adds optional, erased type annotations written in
words (`as`, `of`, `or`) for generics, unions, literal types, `Fn` blocks, and
`record` shapes:

```wren
record Contact { name as String, phone as String or Null }

class Directory(of T) {
  _items as List(of T)
  find(match as Fn(T) as Bool) as T or Null {
    for (item in _items) if (match.call(item)) return item
    return null
  }
}
```

A shared language service (`sdk/wren/language/`) powers completion, hover docs,
refactoring, narrowing, and **Standard**/**Strict** checking across Wrench,
**Scribe**, and **Slide**, backed by generated typed SDK bindings and optional
runtime type checks while debugging in Wrench. See the
[Wrench guide](apps/wrench/help.md) and
[Wren type guide](docs/wren/guide/types.md).

## Legacy OS and app integrations

Yore integrates emulators and OS compatibility layers with its filesystem
(YoreFS), clipboard, windows, and virtual TCP/IP network:

- **Berrrywine (Windows 98 / Win32):** Runs `.exe` programs and `.hlp` WinHelp
  files via an x86 PE interpreter in WebAssembly (`berrry-wine`). Includes a
  catalog of ~110 classic programs and demos, Win98 window frames, file-dialog
  bridges to YoreFS, clipboard sharing, and a virtual LAN uplink.
- **Executor (Classic 68k Mac OS):** Runs System 6/7-era 68k Mac apps without
  an Apple ROM or system software (Executor 2000 in WebAssembly), with rootless
  windows, clipboard, and sockets.
- **Champagne (Mac OS X 10.6):** Runs Snow Leopard programs (TextEdit,
  Calculator, Stickies, and others) on a reimplemented Darwin kernel using
  Apple's 10.6.7 libraries in WebAssembly, opening YoreFS files directly.
- **Pumpkin (Palm OS):** Runs Palm OS apps (`PumpkinOS` with 68k emulation) in
  WebAssembly in either Desktop mode or Handheld PDA mode with Graffiti.
- **DOSBox (MS-DOS):** MS-DOS environment in WebAssembly with `.com`, `.bat`,
  `.exe`, and `.zip` support.
- **Linux:** Boots a real Linux kernel in WebAssembly (`yorenix` / `unkernel`)
  with Debian (`aarch64`) or Nix userspace, mounting `/Home` over 9P and
  displaying guest Wayland apps on the desktop.
- **Machines (Virtual Machines):** Runs full guest operating systems using
  **QEMU** (`x86_64`, `aarch64`, `riscv64`), **v86** (x86), **TinyEMU**
  (RISC-V), **Basilisk II** (68k Mac / System 7.5), and **Mini vMac**, with
  9P/SMB shared folders, clipboard, audio, and YoreNet networking (guest IRC
  and AIM clients can join Buzz rooms).
- **AfterTalk (AppleTalk / AFP):** Browses AppleTalk and AFP servers, mounts
  Classic Mac volumes into YoreFS, and shares folders over AppleShare.
- **Surf (Gecko):** Runs Firefox's Gecko engine compiled to WebAssembly to
  browse YoreNet sites, local files, and the web over Yore's virtual TCP/IP
  stack.
- **Flash, consoles, and games:** **Flash** (Ruffle `.swf` player with an
  Internet Archive catalog), **ScummVM** (point-and-click adventures),
  **Retro** (libretro cores for NES, SNES, Game Boy, Color, GBA, Genesis,
  Master System, and Game Gear), **TIC-80**, **WASM-4**, **DOOM**,
  **ClassiCube**, and **Tux Racer**.
- **Classic speech and MIDI:** Text-to-speech via **MacinTalk**, **DECtalk**,
  **SAM**, eSpeak, Pico, and Flite, plus General MIDI SoundFont playback in
  **Amp**.

## Built-in apps and networking

- **Documents and graphics:** Text, Page, Sheet, Slide, Brush, and Burst share
  YoreFS, drafts, and version history.
- **YoreNet:** Peer-to-peer WebRTC networking (signaled over Nostr relays) for
  **Buzz** (chat and IM), **Mail**, **Wire** (file sharing), **YoreLink**
  (collaborative editing), **Neighbors** (shared folders), **Sync** (folder
  sync), **Spin** (self-hosted websites), **Beacon** (feeds and dev blog), and
  **Chirp** (Nostr).
- **Utilities and reference:** **Omnia** (reference works), **Atlas**
  (multi-era maps), **Amp**, **Groove**, **Cam**, **Scribe** (desktop
  scripting), and **Butler** (local AI assistant).

Large content libraries, models, and some engines download on demand.

## Run it

### Browser

```sh
bun install
bun run dev
```

Open <http://localhost:8000>. Vite transpiles TypeScript on demand and reloads
app windows as you edit. There is no production bundle step.

To run the production service-worker path locally (with the required
cross-origin isolation headers):

```sh
python3 dev-server.py 8000
```

### Native hosts

- macOS native desktop, standalone Mac apps, packaged `Yore.app`, single
  executable, and iOS Simulator: [docs/running-native.md](docs/running-native.md)
  and [docs/native-desktop-manual.md](docs/native-desktop-manual.md)
- Linux Wayland desktop environment: [docs/linux-desktop.md](docs/linux-desktop.md)

## Documentation and license

- [Documentation and development blog](https://docs.yore.computer/)
  ([Help](https://docs.yore.computer/docs/) ·
  [Blog](https://docs.yore.computer/blog/))
- [Architecture, repo layout, and development checks](docs/architecture.md)
- [Wrench guide](apps/wrench/help.md) · [Wren overview](docs/wren/index.md) ·
  [Type-safe Wren](docs/wren/guide/types.md)
- [Running natively (macOS and iOS)](docs/running-native.md) ·
  [Native desktop manual](docs/native-desktop-manual.md) ·
  [Linux desktop](docs/linux-desktop.md)
- [Agent and contributor guide](CLAUDE.md) · [Environment notes](AGENTS.md)
- [Third-party assets and credits](docs/third-party.md)

Yore is released under the [MIT License](LICENSE). Third-party engines,
libraries, fonts, and artwork remain under their respective licenses.
