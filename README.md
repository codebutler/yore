# Yore

**A personal computer from another timeline.**

Yore imagines another way personal computing could have turned out: a cohesive
desktop where modern tools, collaborative documents, a visual app builder, and
decades of classic operating systems and software all share the same windows,
filesystem, clipboard, and peer-to-peer network.

**[Try it now at yore.computer](https://yore.computer/)** — runs straight from
a static site in your browser, with native macOS, Linux, and iOS hosts built
from the same codebase.

Vibe-coded with multiple AI models and coding agents, including Claude Code and
Codex, under human direction. The [development blog](blog/) chronicles the
experiments, wrong turns, and discoveries along the way.

---

## Classic OS & Legacy App Integrations

One of Yore's core ideas is treating software from other eras and operating
systems as first-class citizens on the desktop — wired into Yore's filesystem
(**YoreFS**), clipboard, window manager, and virtual TCP/IP network rather than
trapped in isolated sandboxes.

### Run programs directly (no full VM required)

- **Berrrywine (Windows 98 / Win32):** Runs `.exe` programs and classic `.hlp`
  WinHelp files on an x86 PE interpreter in WebAssembly (`berrry-wine`).
  Includes a browsable catalog of ~110 classic programs and demos, native Win98
  window frames, file-dialog bridges to YoreFS, clipboard sharing, and a
  virtual LAN uplink.
- **Executor (Classic 68k Mac OS):** Runs System 6/7-era 68k Macintosh
  applications with no Apple ROM or system software (Executor 2000 in
  WebAssembly), with rootless windows, clipboard integration, and sockets.
- **Champagne (Mac OS X 10.6 Snow Leopard):** Runs Snow Leopard apps (TextEdit,
  Calculator, Stickies, and more) on a reimplemented Darwin kernel using
  Apple's 10.6.7 libraries in WebAssembly, opening YoreFS documents directly.
- **Pumpkin (Palm OS):** Runs Palm OS applications (`PumpkinOS` with 68k
  emulation) in WebAssembly, switchable between Desktop mode and Handheld PDA
  mode with Graffiti input.
- **DOSBox (MS-DOS):** Full `C:\>` MS-DOS environment in WebAssembly with
  automatic `.com`/`.bat`/`.exe` routing and `.zip` extraction.

### Full operating systems & real Linux

- **Linux:** Boots a real Linux kernel in WebAssembly (`yorenix` / `unkernel`)
  with Debian (`aarch64`) or Nix userspace, sharing `/Home` over 9P and
  rendering guest Wayland GUI apps directly onto the Yore desktop.
- **Machines (Virtual Machines):** Boots full guest operating systems inside a
  window via **QEMU** (`x86_64`, `aarch64`, `riscv64`), **v86** (x86),
  **TinyEMU** (RISC-V), **Basilisk II** (68k Mac / System 7.5), and **Mini
  vMac**. Guests share folders (9P/SMB), clipboard, audio, and YoreNet virtual
  networking — guest IRC and AIM clients can even join Yore's Buzz chat rooms.
- **AfterTalk (AppleTalk / AFP):** Discovers AppleTalk and AFP servers, mounts
  Classic Mac volumes directly into YoreFS, and shares Yore folders over
  AppleShare.

### Web, Flash, consoles & classic media

- **Surf (Gecko):** Firefox's Gecko engine compiled to WebAssembly, browsing
  YoreNet sites, local documents, and the wider web over Yore's virtual TCP/IP
  stack.
- **Flash (Ruffle):** Plays `.swf` Flash movies and games in WebAssembly, with
  an integrated Internet Archive catalog.
- **ScummVM & Retro Consoles:** Point-and-click adventures in **ScummVM**,
  libretro console cores in **Retro** (NES, SNES, Game Boy / Color / GBA,
  Genesis, Master System, Game Gear), plus **TIC-80** and **WASM-4** fantasy
  consoles.
- **Classic 3D & Ports:** **DOOM** (`chocolate-doom`), **ClassiCube**, and
  **Tux Racer**.
- **Classic Speech & MIDI:** Built-in text-to-speech using **MacinTalk**,
  **DECtalk**, **SAM**, eSpeak, Pico, and Flite, plus General MIDI SoundFont
  playback in **Amp**.

---

## Cross-Platform UI Toolkit (YoreUI & Skia)

Every native Yore app and the desktop shell itself are written once in
TypeScript against **YoreUI** (`sdk/gui/`), a custom cross-platform UI library:

- **Fluent, reactive widgets:** Composable widget trees driven by fine-grained
  Solid-style signals, Yoga layout, menus, sheets, tables, split views, dock
  layouts, shortcuts, and a shared window manager — with no app-level DOM or
  CSS code.
- **Pluggable renderers (`sdk/platform/`):**
  - **Browser (DOM):** Serves TypeScript directly with zero build step (`sw.js`
    transpiles `.ts`/`.tsx` on the fly).
  - **Native (Skia):** GPU-accelerated **Skia** (Ganesh Metal on macOS/iOS,
    Skia + Smithay Wayland on Linux) driven through Bun FFI and SDL3, keeping
    frames on the GPU through presentation.
- **One codebase, multiple platforms:**

| Platform | How it runs | Guide |
|---|---|---|
| **Browser** | Static site (DOM renderer + Service Worker) | [Quick start](#quick-start) |
| **macOS native desktop** | Full desktop in a Skia/Metal SDL3 window, packaged `Yore.app`, standalone `.app`s, or single signed executable (with optional AOT) | [Running natively](docs/running-native.md) · [Manual](docs/native-desktop-manual.md) |
| **Linux desktop** | Native Wayland compositor (Smithay + Skia) with every app running as its own AOT-compiled process (D-Bus, PipeWire, CUPS, FUSE) | [Linux desktop](docs/linux-desktop.md) |
| **iOS Simulator** | AOT-compiled Bun executable rendered with Skia (no WebViews; experimental) | [Running natively](docs/running-native.md#ios) |

- **Build apps inside Yore with Wrench:** A visual form designer, Wren code
  editor, debugger, and live collaborative IDE. Apps you create export as
  `.wap` bundles and run across the same YoreUI toolkit and renderers.

---

## Built-In Apps & YoreNet

- **Create & write:** Text, Page (rich documents), Sheet (spreadsheets), Slide
  (presentations), Brush (pixel art), and Burst (vector graphics) — all sharing
  YoreFS, drafts, and document version history.
- **Connect over YoreNet:** Peer-to-peer WebRTC/Nostr networking powers **Buzz**
  (chat rooms & IM), **Mail** (YorePost), **Wire** (file transfer),
  **YoreLink** (live collaborative editing), **Neighbors** (shared folders),
  **Sync** (folder sync), **Spin** (self-hosted websites), **Beacon** (feeds &
  dev blog), and **Chirp** (Nostr).
- **Explore & assist:** **Omnia** (historical reference works), **Atlas**
  (multi-era maps), **Amp / Groove / Cam** (music & media), **Scribe** (desktop
  automation), and **Butler** (local AI assistant).

Large content libraries, models, and some engines install on demand.

---

## Quick Start

### Browser (recommended)

```sh
bun install
bun run dev
```

Open <http://localhost:8000>. Vite transpiles TypeScript on demand and hot
reloads app windows during development (there is no production bundle step).

To run the exact production service-worker path locally (with cross-origin
isolation headers):

```sh
python3 dev-server.py 8000
```

For macOS, Linux, and iOS native builds, see
[docs/running-native.md](docs/running-native.md) and
[docs/linux-desktop.md](docs/linux-desktop.md).

---

## Documentation & License

- [Architecture, repo layout & development checks](docs/architecture.md)
- [Running Yore natively (macOS & iOS)](docs/running-native.md) ·
  [Native desktop manual](docs/native-desktop-manual.md) ·
  [Linux desktop](docs/linux-desktop.md)
- [Contributor & coding-agent guide](CLAUDE.md) · [Environment notes](AGENTS.md)
- [Third-party assets & credits](docs/third-party.md)

Yore is released under the [MIT License](LICENSE). Third-party engines,
libraries, fonts, and artwork remain under their respective licenses.
