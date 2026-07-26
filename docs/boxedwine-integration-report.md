# BoxedWine integration report — real Wine, usermode, on pc

**Status:** research / design — no implementation yet
**Date:** 2026-07-26 (rev 3 — rootless + vnet TCP + improved audio are hard requirements)
**Context:** pc’s Wine app today is [wine-assembly](https://github.com/vgrichina/wine-assembly)
(MIT i486 PE interpreter + Win32 HLE). Compatibility is thin even for Win95-era
apps. This report answers: what would it take to integrate **BoxedWine**
([danoon2/Boxedwine](https://github.com/danoon2/Boxedwine), GPLv2) — which runs
**unmodified 32-bit Wine** under a usermode x86 + Linux syscall shim — fully
into pc.

**Hard product requirements** (same bar as today’s Wine / Executor):

1. **Rootless** — each top-level HWND is a real pc window (`winepc.drv`).
2. **TCP/IP on the existing vnet stack** — guest sockets → `vnet.hostConnect`
   (LAN + wan0), not a private Wisp client and not “offline only.”
3. **Ship-quality audio** — not upstream’s “improved, still not perfect” web
   path; PCM bridged like Executor/ScummVM onto `js/audio.ts` master gain.

**Non-goal:** booting a full Windows/Linux VM (that’s Machines).

---

## 1. Verdict

| Question | Answer |
|----------|--------|
| Does BoxedWine run a real Linux kernel? | **No.** Usermode x86 + ~180 Linux syscalls + TinyCore userspace FS. |
| Does it run real Wine? | **Yes.** Unmodified i386 Wine 3.1–11.0 as guest ELFs. |
| Rootless out of the box? | **No.** Stock build = one SDL “emulated desktop.” |
| Preferred rootless path | **Proper Wine display driver (`winepc.drv`)** — not an X11 composite bridge. |
| TCP out of the box (web)? | **No.** Emscripten sockets → `ENETUNREACH`. **Required:** bridge native sockets → `vnet.hostConnect`. |
| Audio out of the box (web)? | **Usable but poor** (SDL/WebAudio stutter, MT issues). **Required:** replace with pc’s PCM worker→main path. |
| Should it replace wine-assembly? | **Not as default.** Keep assembly as light MIT path; BoxedWine + `winepc.drv` for hard apps — both rootless + networked. |
| Biggest costs | `winepc.drv` + `/dev/pcwm`; socket→vnet patch; audio rewrite; pinned Wine FS; GPLv2; ~35–50 MB FS. |

**Product shape:** dual-engine `wine` app. Assembly stays default opener.
BoxedWine path **ships** rootless + vnet TCP + decent audio. A single framed
canvas is spike-only / fullscreen fallback — not the shipping window model.

---

## 2. What we have today (wine-assembly)

```
Filer / catalog
  → pe.ts sniff (PE vs DOS→DOSBox)
  → classic Worker (guest-worker → guest-main)
      → wine-assembly WAT interpreter + Win32 HLE
      → Win98Renderer paints OffscreenCanvas per HWND
  ← protocol: view-open / geom / input / audio / clipboard / SyncVfs / SyncSock
  → wine-worker-shell mounts real pc windows (native or managed chrome)
```

Hard product requirements to preserve for BoxedWine:

- **One process per `.exe`** (`instanceKey` = inode), Worker-isolated (#594).
- **Rootless** — each top-level HWND → a real `.tk-window`;
  `cb.wine.decorations` = `native` | `managed`.
- **Live FS** — exe-folder `C:\` + `Z:\` → `/Home`.
- **TCP/IP on vnet** — `hostConnect` (LAN + wan0), same seam as assembly
  winsock / Executor MacTCP; not offline-only.
- **Decent audio** — PCM onto `js/audio.ts`, not stock web SDL stutter.
- **Clipboard** across host apps.

Portable seams: catalog UI, `pe.ts` + DOSBox handoff, SyncVfs/futex, app
lifecycle, progress/watchdog.

Do **not** overload wine-assembly’s WAT-specific protocol forever — but the
**compositor contract** (hwnd-keyed view-open / geom / paint / input) is the
right shape for `winepc.drv` to target. Prefer a shared `WineRootlessHost`
interface both engines can drive.

---

## 3. What BoxedWine actually is

### 3.1 Stock stack

```
Win16 / Win32 PE
  → Wine (i386 ELF) + wineserver (guest process)
    → Linux syscalls
      → BoxedWine CPU + syscall shim + soft MMU
        → winex11.drv → BoxedWine X11 server → ONE SDL canvas
        → OSS /dev/dsp → SDL audio
        → sockets: native (desktop) / ENETUNREACH (Emscripten)
```

Sources: [README](https://github.com/danoon2/Boxedwine/blob/master/README.md),
[CPUemulation.md](https://github.com/danoon2/Boxedwine/blob/master/docs/CPUemulation.md),
[VOGONS 26R1](https://www.vogons.org/viewtopic.php?t=108211) (dropped custom
`winex11.drv` in favor of X11 emulation),
[PR #151](https://github.com/danoon2/Boxedwine/pull/151) (WASM JIT).

### 3.2 Why BoxedWine left custom drivers

Author replaced a forked `winex11.drv` with in-process X11 emulation because
upstream `winex11` churn (Vulkan, Wayland, …) made keeping a fork painful
after Wine ~5. That was the right call **for a single SDL desktop**. It is the
**wrong** default for pc: we need HWND→host-window as a first-class ABI, and
X11 is an impedance layer in the wrong direction.

### 3.3 Payload / license / web gaps (unchanged)

| Asset | Size |
|-------|------|
| `boxedwine.wasm` (MT) | ~2.3 MB |
| Wine 6 / 11 stripped zip | ~35.5 MB / ~47 MB |

- **GPLv2** emulator + Wine LGPL inside the zip — same precedent as DOSBox/QEMU.
- Web stock: no GL/D3D→WebGL; TCP stubbed; audio imperfect. **pc build must
  fix TCP + audio** (§5.4–5.5). WASM JIT ~2.5× interp.

---

## 4. Rootless architecture — `winepc.drv` (preferred)

### 4.1 Why a proper driver beats an X11 bridge

| | X11 bridge (rejected for shipping) | `winepc.drv` |
|--|-----------------------------------|--------------|
| Semantics | Infer HWND life from X Map/Configure/Damage | `pCreateWindow` / `pWindowPosChanged` / `pCreateWindowSurface` — native Wine |
| Popups / owned / layered | Heuristics against X transient hints | Driver decides with Win32 style bits |
| Z-order / activation | Fight Wine’s “decorate myself, no WM” mode | Driver owns `pActivateWindow` / insert-after |
| Maintenance | Coupled to BoxedWine’s X server quirks | Coupled to Wine’s `user_driver_funcs` (stable-ish; pin Wine version) |
| Prior art in Wine | None for “fake WM on top of winex11” | **wineandroid.drv**, **winemac.drv**, **winewayland.drv** |
| BoxedWine fit | Uses the path they optimized for SDL | Needs a small host device (like `/dev/dsp`) |

**Decision:** X11 bridge is spike-only if ever useful. Shipping path is a real
Wine user/graphics driver.

### 4.2 Prior art to copy

**Closest: `wineandroid.drv`.** HWND → host surfaces via ioctl/socket to a
separate UI process; `pCreateWindow` / `pWindowPosChanged` /
`pCreateWindowSurface`; buffer queue for pixels. pc is the “UI process.”

Also relevant:

- **`winemac.drv`** — one Cocoa window per top-level HWND (rootless desktop).
- **`winewayland.drv`** — modern `window_surface` + toplevel/transient split.
- **Executor `pcbridge.cpp` + `rootless-window.ts`** — in-repo host compositor
  pattern (seqlock window table, dirty rects, input ring). Different guest ABI,
  same pc-side job.

### 4.3 Target stack (shipping)

```
Win32 app
  → Wine user32 / win32u
    → winepc.drv  (PE)  +  winepc.so unixlib  (ELF, guest)
         │
         │  ioctl / read / write on /dev/pcwm
         │  (or SEQPACKET unix socket to a BoxedWine “host” endpoint)
         ▼
BoxedWine kernel device  (new, ~like /dev/dsp)
         │
         │  SAB + protocol  (hwnd, rects, dirty, buffer ptr / copy, title, z)
         ▼
pc Worker shell  →  WineRootlessHost
         │
         ▼
one cb-window + OffscreenCanvas per top-level HWND
(native guest CSD  or  managed pc titlebar)
```

Wine’s X11 driver is **not loaded** in our prefix (`HKEY_CURRENT_USER\Software\
Wine\Drivers` / build-time: ship FS without relying on winex11). BoxedWine’s
X11 server can stay in the binary unused, or we compile it out later.

### 4.4 Driver surface (`user_driver_funcs`)

Implement the windowing + surface subset first (GDI apps). Defer
`pOpenGLInit` / `pVulkanInit` (web can’t host them usefully yet).

**Must for rootless GDI v1:**

| Hook | Role |
|------|------|
| `pUpdateDisplayDevices` / `pChangeDisplaySettings` | Report one (or N) monitors sized to the pc desktop |
| `pCreateDesktop` / `pSetDesktopWindow` | Desktop hwnd; usually invisible on pc |
| `pCreateWindow` / `pDestroyWindow` | Host view create/destroy |
| `pShowWindow` / `pWindowPosChanging` / `pWindowPosChanged` | Map, move, resize, z-order → shell |
| `pSetWindowText` / `pSetWindowIcons` | Title / icon |
| `pSetParent` | Owned / child reparent (popups) |
| `pSetCapture` / `pActivateWindow` | Focus + capture |
| `pProcessEvents` | Pump host→guest input (translate to Wine messages) |
| `pCreateWindowSurface` + `window_surface_funcs` | Backing store; flush dirty → host canvas |
| `pSetCursor` | Cursor id / custom bitmap → `css/cursors` map |
| Clipboard hooks (`pUpdateClipboard` / …) | Bridge to `js/clipboard.ts` |
| `pSysCommand` | SC_CLOSE / minimize / restore ↔ pc chrome |

**Layered / shaped windows:** needed for real menus and some splash screens —
android/wayland have paths; budget them in v1.1 if Notepad menus work via
owned popups alone.

**Fullscreen exclusive / DirectDraw:** may temporarily take over a single
maximized pc window (still “a real window,” not a nested virtual desktop of
many apps). Document as the fullscreen policy; multi-HWND rootless remains
the default for overlapped GDI.

### 4.5 Host device ABI (`/dev/pcwm`)

Keep the guest driver dumb: it only marshals Wine callbacks. BoxedWine grows
a virtual character device (pattern: `/dev/dsp`, `/dev/fb0`, `/dev/input/event*`
already in-tree).

Suggested message types (bidirectional, length-prefixed or ioctl codes):

**Guest → host**

- `CREATE` / `DESTROY` (hwnd, parent, style, exstyle)
- `POS` (hwnd, window/client/visible rects, insert_after, flags)
- `TITLE` / `ICON`
- `SURFACE_FLUSH` (hwnd, dirty rect, format, guest physical addr + pitch **or**
  copied bits into a ring — copy is simpler for wasm soft-MMU)
- `CURSOR` / `CLIPBOARD_SET`
- `QUIT` / fatal

**Host → guest**

- Input: move / button / wheel / key (desktop coords → driver maps to hwnd)
- Chrome: close / minimize / restore / resize (managed mode)
- `CLIPBOARD_GET`
- Display: desktop size change (`native` mode = pc desktop)

**Memory:** prefer **copy-out on flush** for v1 (avoid pinning guest pages
across Atomics waits). Upgrade to shared mapping later if profiling demands it
(Executor shares wasm memory; BoxedWine soft-MMU makes that sharper).

Pin the ABI in `docs/` + a bun-tested codec module (same discipline as
`js/apps/wine/worker/protocol.ts`).

### 4.6 pc compositor

Extract a small **`WineRootlessHost`** used by:

1. today’s wine-assembly shell (adapter over existing `view-open` protocol), and
2. the BoxedWine `/dev/pcwm` servicer.

Responsibilities (already exist in spirit in `wine-worker-shell.ts`):

- Mount / adopt / close toolkit windows per hwnd
- `transferControlToOffscreen` per view
- `native` vs `managed` chrome (`cb.wine.decorations`)
- Input coordinate mapping; modal / capture
- Dropdown / owned-popup surfaces
- Watchdog, clipboard poll, teardown

Do **not** invent a second compositor. Rootless is one product surface.

### 4.7 Building the driver into the Wine FS

BoxedWine’s Wine zips are built with `tools/buildWine/buildAll.sh` (Debian 11
i386 VM). Our pipeline:

1. Fork/patch that recipe to build **`winepc.drv` + `winepc.so`** against a
   **pinned Wine tag** (start with **Wine 11.0** to match current BoxedWine FS).
2. Install driver into the zip; set registry so Wine loads `pc` instead of `x11`.
3. Publish as pc disc/files package (`ensurePackage`), not as a git blob if
   multi-version; keep build scripts + driver source in-repo
   (`vendor/boxedwine/winepc/` or `js/apps/wine/winepc-drv/`).
4. `fetch.sh` rebuilds emulator wasm; separate job rebuilds Wine FS when the
   driver or Wine pin moves.

**Churn policy:** pin Wine; bump deliberately. This is the maintenance cost
BoxedWine avoided — we accept it because rootless is mandatory. Tracking
`WINE_GDI_DRIVER_VERSION` / `user_driver_funcs` layout diffs is the main rebase
tax.

### 4.8 Why not only a unixlib without a full driver?

A hack that intercepts winex11’s X calls still leaves X semantics in the middle.
`__wine_set_user_driver` is the supported plug point; use it.

---

## 5. Rest of the integration (unchanged intent)

### 5.1 Layout

```
js/apps/wine/
  engines/assembly/          # today’s stack (moved)
  engines/boxed/             # BoxedWine worker + /dev/pcwm servicer
  rootless-host.ts           # shared compositor
  winepc-abi.ts              # bun-tested host↔guest codec
vendor/boxedwine/
  SOURCE.md, LICENSE, fetch.sh
  boxedwine.{js,wasm}        # JIT build from master
  patches/                   # /dev/pcwm, sockets→vnet, PCM audio, …
  winepc/                    # driver sources + Wine FS build notes
```

### 5.2 Engine selection

| Trigger | Engine |
|---------|--------|
| Default `.exe` | wine-assembly |
| Catalog `engine: "boxed"` / pref / Open With | BoxedWine + winepc |
| DOS MZ | DOSBox |
| Future: NE / Win16 | Prefer BoxedWine (assembly can’t) |

### 5.3 Worker / packaging / FS

- Classic Worker + Emscripten Module; prefer **WASM JIT** build; COOP/COEP
  already OK.
- Emulator in `vendor/boxedwine/`; Wine+driver FS via `ensurePackage`.
- Mount exe dir + `/Home` as drives; writable overlay under
  `/Home/Library/Wine/Boxed/<instance>/`. Strategy A SyncVfs (not
  assembly’s VirtualFS wrap).

### 5.4 Networking — hard requirement (vnet)

Stock web BoxedWine: `KNativeSocketObject` early-returns;
`connect`/`send`/… → `nativeNetworkUnavailable` → **`ENETUNREACH`**.
Unacceptable for shipping.

**Required path** — same seam as wine-assembly winsock and Executor MacTCP:

```
Wine ws2_32 / Linux socket syscalls
  → BoxedWine socketcall handlers
  → patched KNativeSocket (Emscripten)
  → SAB / Atomics servicer (Worker parked on blocking recv)
  → main: vnet.hostConnect(host, port) → HostSocket
       → lwIP stack
            → LAN guest  or  wan0 → Wisp
```

Rules:

- **Do not** open a private Wisp client from the Wine engine. Apps are pc apps
  for routing purposes: one stack, gateway `10.0.2.1`, LAN vs WAN via
  `classifyDest` (`js/vnet/host-socket.ts`).
- Reuse the **NetBackend / HostSocket** shape already proven in
  `js/apps/wine/worker/winsock.ts` and `js/apps/executor/mactcp-servicer.ts`.
- Patch lives in `vendor/boxedwine/patches/` (GPL). Guest Wine stays stock —
  real `ws2_32` talking to emulated Linux sockets.
- Gate on the same Internet uplink / WAN prefs as today’s Wine (inert /
  clear errors when uplink is off at launch — don’t hang forever).
- Blocking `recv` must heartbeat the watchdog (assembly already does this).
- UDP / `select` / nonblocking: implement enough for Win95–XP era apps that
  matter; document gaps. TCP connect/send/recv/close + gethostbyname/getaddrinfo
  are the Phase 1 bar (PuTTY-class).

### 5.5 Audio — hard requirement (improve, don’t inherit)

Upstream web notes: “Improved audio… still not perfect”; MT still stutters;
demo site has hit audio index OOB. Shipping must clear that bar.

**Required path** — Executor / ScummVM pattern, not stock Emscripten SDL
WebAudio inside the Module:

```
Guest waveOut / DirectSound / MIDI
  → Wine → OSS /dev/dsp (or BoxedWine’s mixer)
  → pc patch: pull PCM into a SAB ring or transferable buffers
  → Worker posts planar PCM on buffer cadence
  → main: js/audio.ts ensureAudio / master gain
```

Work items:

- Bypass or replace the broken MT SDL audio proxy
  (`boxedwine-multithreaded-audio.js`) with an explicit PCM bridge.
- Clock Wine’s audio from the **playback** side (underrun → silence, not
  guest timewarp that desyncs). Upstream already notes timing still wants
  audio callbacks even with `-nosound`.
- Respect system mute / master gain; tear down on `onQuit`.
- Acceptance: Space Cadet / ski / a waveOut demo play without crackle under
  both ST and MT JIT builds; long session doesn’t drift into robot audio.
- MIDI: Wine’s winmm → FluidSynth or tinysynth later if a title needs it;
  PCM path first.

---

## 6. Work breakdown

### Phase 0 — Boot spike (framed OK, not shippable UX)

- Vendor BoxedWine JIT wasm; run notepad/SkiFree on one OffscreenCanvas.
- Prove Worker, memory, teardown.
- **Exit:** process runs; pixels appear. No catalog yet.

### Phase 1 — Rootless GDI + vnet TCP + audio bridge

Ship blockers in one milestone (can sequence internally, but none are
“Phase 2 nice-to-haves”):

1. **`winepc.drv` MVP** — §4.4 hooks; `/dev/pcwm`; `WineRootlessHost`;
   Wine11 FS; `native` chrome; Notepad + Solitaire as separate pc windows.
2. **Sockets → `vnet.hostConnect`** — patch Emscripten native socket path;
   SAB servicer; LAN + wan0; watchdog-safe blocking recv; PuTTY-class TCP.
3. **PCM audio bridge** — Worker→main onto `js/audio.ts`; no stock SDL
   WebAudio path in the shipping build; crackle-free acceptance demos.

**Exit:** rootless windows + a guest TCP client reaches LAN and (with uplink)
WAN + audio is clearly better than upstream web demos.

### Phase 2 — Product completeness

- `managed` chrome; owned popups / menus; cursors parity.
- Exe-folder mount + Z: + overlay persistence.
- UDP / select / nonblocking coverage as demos demand.
- Watchdog; Open With; help.md; catalog badges.
- E2E: rootless + TCP + audio (`scripts/e2e/boxedwine-*.mjs`).
- **Exit:** dual-engine Wine app; assembly still default; BoxedWine for
  tagged / opted-in titles.

### Phase 3 — Hardening

- Layered windows; fullscreen DirectDraw policy.
- Audio MIDI / multi-stream mixing if needed.
- Payload diet; multi-instance memory cap.
- Optional: strip unused X11 server from BoxedWine build.
- GL/WebGPU — only if a real title demands it; separate design.
- Wine pin bumps.

---

## 7. Explicit non-goals

- Shipping framed-only BoxedWine as the product window model.
- X11 composite bridge as the long-term rootless design.
- Offline-only or “private Wisp client” networking (must use vnet).
- Shipping stock Emscripten SDL WebAudio without the PCM bridge.
- Compiling WineHQ alone to wasm (still needs CPU + Unix ABI).
- qemu-user / Box64-in-browser as the first attempt.
- Post-2010 D3D in-tab promises.

---

## 8. Comparison matrix

| | wine-assembly | BoxedWine + winepc (pc) | BoxedWine stock web | Machines |
|--|---------------|-------------------------|---------------------|----------|
| Real Wine | No | **Yes** | Yes | Real Windows |
| Rootless pc windows | Yes | **Yes (required)** | No | Guest desktop |
| TCP via vnet | Yes (winsock bridge) | **Yes (required)** | No (`ENETUNREACH`) | Guest NIC |
| Audio quality | Proxy graph (OK) | **PCM bridge (required)** | Poor / stutter | Guest |
| Driver model | HLE host imports | **Wine user driver** | winex11→X11→SDL | virtio/GPU |
| Win16 | →DOSBox | Yes | Yes | In guest |
| Web 3D | Partial stubs | No (deferred) | No | Guest |
| Payload | Tiny | ~2.3 MB + 35–50 MB FS | same | Huge |
| License | MIT | GPLv2 + LGPL Wine | same | Engine-dependent |

---

## 9. Risks

1. **`user_driver_funcs` churn** — pin Wine 11; budget rebase when bumping.
2. **Surface flush performance** — copy-out may be heavy; profile before
   sharing guest pages.
3. **Popup / menu correctness** — pain center; assembly already special-cases
   dropdown canvases.
4. **Socket semantics under soft-MMU** — blocking poll/`select` across many
   fds; nonblocking + `WSAAsyncSelect` apps. Start with blocking TCP; expand
   with real titles (PuTTY draft #770 is the assembly canary).
5. **Audio clocking** — guest assumes OSS fragments; wrong cadence → crackle
   or desync. Match Executor’s buffer-cadence transfer, measure under load.
6. **GPL patches** (`/dev/pcwm`, sockets, audio) — reapply via `patches/` on
   every fetch.
7. **JIT maturity** — pin commit; demo matrix (UI + TCP + audio) before
   Phase 1 done.

---

## 10. Decision ask (updated)

1. **App shape:** dual-engine `wine` (recommended) vs separate `boxedwine` app?
2. **Default opener:** assembly remains default? (recommended)
3. **Wine pin:** Wine 11.0 FS for v1?
4. **Flush strategy:** copy-out v1 OK?
5. **Fullscreen DDraw:** single maximized pc window OK as policy?

**Not questions** (requirements): rootless via `winepc.drv`; TCP via
`vnet.hostConnect`; improved PCM audio bridge.

---

## 11. References

**Wine drivers**

- `include/wine/gdi_driver.h` — `user_driver_funcs`, `window_surface`
- `dlls/wineandroid.drv/` — ioctl/host UI split (best template)
- `dlls/winemac.drv/` — rootless desktop windows
- `dlls/winewayland.drv/` — modern surface/toplevel model
- `dlls/win32u/driver.c` — loader / null driver defaults

**BoxedWine**

- https://github.com/danoon2/Boxedwine
- https://www.vogons.org/viewtopic.php?t=108211 — why custom winex11 died
- https://github.com/danoon2/Boxedwine/pull/151 — WASM JIT
- `docs/How-To-Build-Wine-FileSystem.md` — FS build

**pc**

- `js/apps/wine/wine-worker-shell.ts` — current rootless host
- `js/apps/executor/rootless-window.ts` — seqlock compositor precedent
- `docs/vfs-sync-api-plan.md`, `.claude/rules/{workers,vendoring,sdl-emscripten,disc-packages}.md`
