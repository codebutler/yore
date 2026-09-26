# BoxedWine integration report — real Wine, usermode, on pc

**Status:** Phase 0 green; Phase 1 host seams landed (TCP ✅, PCM bridge ✅,
`/dev/yorewm` + `WineRootlessHost` + ABI ✅). **Default root FS is Wine 11 +
`wineyore.drv`** (R2 package `boxedwine-fs` via `ensurePackageBlob`) with
`Graphics=yore`.
X11→YORE bridge **removed**. `/dev/yorewm` reassembles page-split guest writes.
Phase 2: any PE zip-on-the-fly; SyncVfs host SABs; UDP via `hostUdpConnect`;
watchdog; owned-popup / clipboard / cursor / fullscreen. Phase 3: DirectDraw =
one maximized pc window; single-instance memory cap.
**Date:** 2026-07-27 (rev 12 — wineyore default; X11 bridge deleted)
**Context:** pc’s Wine app today is [wine-assembly](https://github.com/vgrichina/wine-assembly)
(MIT i486 PE interpreter + Win32 HLE). Compatibility is thin even for Win95-era
apps. This report answers: what would it take to integrate **BoxedWine**
([danoon2/Boxedwine](https://github.com/danoon2/Boxedwine), GPLv2) — which runs
**unmodified 32-bit Wine** under a usermode x86 + Linux syscall shim — fully
into pc.

**Hard product requirements** (same bar as today’s Wine / Executor / Linux app):

1. **Rootless** — each top-level HWND is a real pc window (`wineyore.drv`).
2. **TCP/IP on the existing vnet stack** — guest sockets → `vnet.hostConnect`
   (LAN + wan0), not a private Wisp client and not “offline only.”
3. **Ship-quality audio** — not upstream’s “improved, still not perfect” web
   path; PCM bridged onto `sdk/system/audio.ts` master gain (Executor / ScummVM /
   linux-wasm `guest-audio` patterns).

**Non-goals:** full Windows/Linux VM (Machines); hosting Wine on pc’s
**linux-wasm** kernel (wrong ISA — §3.4).

---

## 1. Verdict

| Question | Answer |
|----------|--------|
| Does BoxedWine run a real Linux kernel? | **No.** Usermode x86 + ~180 Linux syscalls + TinyCore userspace FS. |
| Does it run real Wine? | **Yes.** Unmodified i386 Wine 3.1–11.0 as guest ELFs. |
| Run Wine on pc’s linux-wasm kernel instead? | **No.** That kernel is `wasm32-linux-musl`; Wine needs x86. Steal its *seams*, not its process model (§3.4). |
| Rootless out of the box? | **No.** Stock build = one SDL “emulated desktop.” |
| Preferred rootless path | **`wineyore.drv`** (Wine user driver) — same *product* shape as linux-wasm’s Wayland→one-yore-window-per-toplevel. |
| TCP out of the box (web)? | **No.** Emscripten → `ENETUNREACH`. **Required:** → `vnet.hostConnect` (linux-wasm uses virtio-net→vnet; we use host-socket seam). |
| Audio out of the box (web)? | **Poor.** **Required:** PCM→`sdk/system/audio.ts` (mirror `sdk/lib/linux/internal/guest-audio.ts`). |
| Should it replace wine-assembly? | **Not as default.** Dual-engine; assembly stays light MIT path. |
| Biggest costs | `wineyore.drv` + `/dev/yorewm`; socket→vnet; audio rewrite; pinned Wine FS; GPLv2; ~35–50 MB FS. |

**Product shape:** dual-engine `wine` app. Assembly stays default opener.
BoxedWine path **ships** rootless + vnet TCP + decent audio. A single framed
canvas is spike-only / fullscreen fallback — not the shipping window model.

**Integration motto:** BoxedWine supplies x86 + Wine; **pc’s linux-wasm /
Executor / assembly seams** supply how a guest talks to the desktop (windows,
vnet, audio, host FS). Do not reinvent those.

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
- **Rootless** — each top-level HWND → a real `.yore-window`;
  `yore.wine.decorations` = `native` | `managed`.
- **Live FS** — exe-folder `C:\` + `Z:\` → `/Home`.
- **TCP/IP on vnet** — `hostConnect` (LAN + wan0), same seam as assembly
  winsock / Executor MacTCP; not offline-only.
- **Decent audio** — PCM onto `sdk/system/audio.ts`, not stock web SDL stutter.
- **Clipboard** across host apps.

Portable seams: catalog UI, `pe.ts` + DOSBox handoff, SyncVfs/futex, app
lifecycle, progress/watchdog.

Do **not** overload wine-assembly’s WAT-specific protocol forever — but the
**compositor contract** (hwnd-keyed view-open / geom / paint / input) is the
right shape for `wineyore.drv` to target. Prefer a shared `WineRootlessHost`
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

### 3.4 Why not run Wine on pc’s linux-wasm kernel?

pc already ships a **real Linux** compiled to WebAssembly
(`vendor/linux-wasm/`, `docs/linux.md`, nix-wasm). That is a tempting host for
“real Wine on real Linux” — and it is the **wrong** host.

| | **linux-wasm (Linux app)** | **BoxedWine (Wine path)** |
|--|---------------------------|---------------------------|
| What | Linux ~7 `vmlinux.wasm` + musl/Nix userspace | Usermode x86 CPU + ~180 Linux syscalls |
| Guest ISA | **`wasm32-linux-musl`** | **i386** |
| How programs run | `binfmt_wasm` + `dylink.0` modules | ELF32 + Wine PE loader |
| Stock i386 Wine? | **Cannot execute** | **Designed for this** |
| UI today | Wayland → Greenfield → one pc window / toplevel | SDL one desktop (we replace with `wineyore.drv`) |
| Net / audio | virtio-net→vnet, virtio-snd→`guest-audio` | Must be patched to the same pc sinks |

Wine needs **x86 for the PE** (and normally i386 unixlibs) **plus** a
Linux-shaped ABI. linux-wasm gives a Linux ABI only to **wasm32** binaries.
Rebuilding Wine for `wasm32-musl` still leaves the PE CPU unsolved — you’d add
qemu-user / a second emulator *inside* the guest (slower and harder than
BoxedWine’s direct shim). Nested `qemu-i386-on-wasm32` is explicitly rejected.

**What we take from linux-wasm instead** — the *pc integration patterns*, not
the process model:

| Seam | linux-wasm prior art | BoxedWine plan |
|------|----------------------|----------------|
| Rootless windows | `js/linux/wayland-compositor.ts` — one `yore-window` per Wayland toplevel | `wineyore.drv` + `WineRootlessHost` — one window per HWND |
| Network | virtio-net attached to vnet bridge (`kernel-service.ts`) | Native sockets → **`vnet.hostConnect`** (same stack; host-socket seam, not a second NIC) |
| Audio | `sdk/lib/linux/internal/guest-audio.ts` — virtio-snd PCM → `sdk/system/audio.ts` | OSS/`/dev/dsp` → PCM bridge → **same** `sdk/system/audio.ts` |
| Host files | 9P `/mnt/yore` → `sdk/system/files/internal` | Mount exe dir + `/Home` as Wine drives (SyncVfs / Strategy A); same VFS truth |
| Control plane | vsock `/Ctl` + `pcctl` | Worker protocol + watchdog (lighter; no need for full vsock) |

linux-wasm remains the home for **wasm32 Linux + Wayland** apps. Machines
remains the home for “boot a full x86 Linux/Windows disk and install Wine
there” if anyone wants that blunt instrument. Neither replaces BoxedWine for
usermode Win32 on the desktop.

---

## 4. Rootless architecture — `wineyore.drv` (preferred)

### 4.1 Why a proper driver beats an X11 bridge

| | X11 bridge (rejected for shipping) | `wineyore.drv` |
|--|-----------------------------------|--------------|
| Semantics | Infer HWND life from X Map/Configure/Damage | `pCreateWindow` / `pWindowPosChanged` / `pCreateWindowSurface` — native Wine |
| Popups / owned / layered | Heuristics against X transient hints | Driver decides with Win32 style bits |
| Z-order / activation | Fight Wine’s “decorate myself, no WM” mode | Driver owns `pActivateWindow` / insert-after |
| Maintenance | Coupled to BoxedWine’s X server quirks | Coupled to Wine’s `user_driver_funcs` (stable-ish; pin Wine version) |
| Prior art in Wine | None for “fake WM on top of winex11” | **wineandroid.drv**, **winemac.drv**, **winewayland.drv** |
| Prior art on pc | — | linux-wasm Wayland compositor + Executor rootless — **one host window per guest surface** |
| BoxedWine fit | Uses the path they optimized for SDL | Needs a small host device (like `/dev/dsp`) |

**Decision:** X11 bridge is spike-only if ever useful. Shipping path is a real
Wine user/graphics driver. Aim for the same desktop illusion linux-wasm already
targets for Wayland clients — guest surfaces are first-class pc windows.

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
    → wineyore.drv  (PE)  +  wineyore.so unixlib  (ELF, guest)
         │
         │  ioctl / read / write on /dev/yorewm
         │  (or SEQPACKET unix socket to a BoxedWine “host” endpoint)
         ▼
BoxedWine kernel device  (new, ~like /dev/dsp)
         │
         │  SAB + protocol  (hwnd, rects, dirty, buffer ptr / copy, title, z)
         ▼
pc Worker shell  →  WineRootlessHost
         │
         ▼
one yore-window + OffscreenCanvas per top-level HWND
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
| `pProcessEvents` | Pump host→guest input (translate to Wine messages) — **but see the trap below: it never runs here** |
| `pCreateWindowSurface` + `window_surface_funcs` | Backing store; flush dirty → host canvas |
| `pSetCursor` | Cursor id / custom bitmap → `css/cursors` map |
| Clipboard hooks (`pUpdateClipboard` / …) | Bridge to `sdk/system/clipboard.ts` |
| `pSysCommand` | SC_CLOSE / minimize / restore ↔ pc chrome |

**Trap — `pProcessEvents` is dead code without a queue fd.** win32u calls it
from exactly one place, `process_driver_events()`
(`dlls/win32u/message.c`), and only when the queue's internal `QS_DRIVER` bit
is set. The server sets that bit in exactly one place too,
`msg_queue_poll_event()` (`server/queue.c`) — i.e. when the fd a driver handed
to `set_queue_fd()` becomes readable. wineyore.drv cannot register `/dev/yorewm`
that way (wineserver polling a SAB device that shares its turn with the guest's
own SURFACE_FLUSH writes wedges the single-threaded emulator before any HWND
exists), so `QS_DRIVER` is never set and the hook never fires.

Consequence, and the shape of the fix: host→guest input has to be drained by
something other than the app's message loop. Draining opportunistically from
`window_surface_flush` — which is where it started — ties input to painting:
an app with a blinking caret looks fine, an app sitting on a static modal
dialog never sees a single click. The shipping answer is a **dedicated drain
thread**, the same pattern as winewayland.drv's `read_events` thread:
`DllMain` → `CreateThread` → a unixlib call that polls the device and injects
via `NtUserSendHardwareInput` regardless of what the app is doing. It polls
(with backoff) rather than blocking, because a blocking read holds the SAB turn
and stalls the guest's own painting.

**Layered / shaped windows:** needed for real menus and some splash screens —
android/wayland have paths; budget them in v1.1 if Notepad menus work via
owned popups alone.

**Fullscreen exclusive / DirectDraw:** may temporarily take over a single
maximized pc window (still “a real window,” not a nested virtual desktop of
many apps). Document as the fullscreen policy; multi-HWND rootless remains
the default for overlapped GDI.

### 4.5 Host device ABI (`/dev/yorewm`)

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
`apps/wine/worker/protocol.ts`).

### 4.6 pc compositor

Extract a small **`WineRootlessHost`** used by:

1. today’s wine-assembly shell (adapter over existing `view-open` protocol), and
2. the BoxedWine `/dev/yorewm` servicer.

Responsibilities (already exist in spirit in `wine-worker-shell.ts`):

- Mount / adopt / close toolkit windows per hwnd
- `transferControlToOffscreen` per view
- `native` vs `managed` chrome (`yore.wine.decorations`)
- Input coordinate mapping; modal / capture
- Dropdown / owned-popup surfaces
- Watchdog, clipboard poll, teardown

Do **not** invent a second compositor. Rootless is one product surface.

**Study, don’t merge:** `js/linux/wayland-compositor.ts` solves the same
host problem (toplevel lifecycle → toolkit windows, input routing, damage).
Wine HWNDs are not Wayland surfaces — keep a Wine-specific host — but steal
lifecycle/edge-case lessons (transient popups, resize, close races) and any
shared helpers that are truly generic (OffscreenCanvas adopt, chrome modes).
Do **not** route Wine through Greenfield/Sommelier; that stacks two display
servers for no ISA win.

### 4.7 Building the driver into the Wine FS

BoxedWine’s Wine zips are built with `tools/buildWine/buildAll.sh` (Debian 11
i386 VM). Our pipeline:

1. Fork/patch that recipe to build **`wineyore.drv` + `wineyore.so`** against a
   **pinned Wine tag** (start with **Wine 11.0** to match current BoxedWine FS).
2. Install driver into the zip; set registry so Wine loads `pc` instead of `x11`.
3. Publish as pc disc/files package (`ensurePackage`), not as a git blob if
   multi-version; keep build scripts + driver source in-repo
   (`vendor/boxedwine/wineyore/` or `apps/wine/wineyore-drv/`).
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
apps/wine/
  engines/assembly/          # today’s stack (moved)
  engines/boxed/             # BoxedWine worker + /dev/yorewm servicer
  rootless-host.ts           # shared compositor
  yorewm-abi.ts              # bun-tested host↔guest codec
vendor/boxedwine/
  SOURCE.md, LICENSE, fetch.sh
  boxedwine.{js,wasm}        # JIT build from master
  patches/                   # /dev/yorewm, sockets→vnet, PCM audio, …
  wineyore/                    # driver sources + Wine FS build notes
```

### 5.2 Engine selection

| Trigger | Engine |
|---------|--------|
| Default `.exe` | wine-assembly |
| Catalog `engine: "boxed"` / pref / Open With | BoxedWine + wineyore |
| DOS MZ | DOSBox |
| Future: NE / Win16 | Prefer BoxedWine (assembly can’t) |

### 5.3 Worker / packaging / FS

- Classic Worker + Emscripten Module; prefer **WASM JIT** build; COOP/COEP
  already OK.
- Emulator in `vendor/boxedwine/`; Wine+driver FS via `ensurePackage`.
- Mount exe dir + `/Home` as drives; writable overlay under
  `/Home/Library/Wine/Boxed/<instance>/`. Strategy A SyncVfs (not
  assembly’s VirtualFS wrap).
- **FS product goal** matches linux-wasm’s `/mnt/yore` idea: the guest sees the
  same VFS truth the desktop does. Implementation differs (Wine drive letters
  + SyncVfs, not virtio-9p inside BoxedWine) — don’t port ninep into the
  emulator unless Strategy A proves insufficient.

### 5.4 Networking — hard requirement (vnet)

Stock web BoxedWine: `KNativeSocketObject` early-returns;
`connect`/`send`/… → `nativeNetworkUnavailable` → **`ENETUNREACH`**.
Unacceptable for shipping.

**Required path** — same seam as wine-assembly winsock and Executor MacTCP
(and the same **vnet** linux-wasm’s virtio-net plugs into):

```
Wine ws2_32 / Linux socket syscalls
  → BoxedWine socketcall handlers
  → patched KNativeSocket (Emscripten)
  → SAB / Atomics servicer (Worker parked on blocking recv)
  → main: vnet.hostConnect(host, port) → HostSocket
       → lwIP stack
            → LAN guest  or  wan0 → Wisp
```

Two pc net models — pick host-socket for BoxedWine:

| Model | Used by | Why / why not for BoxedWine |
|-------|---------|------------------------------|
| **Guest NIC** (virtio-net → vnet bridge) | linux-wasm, Machines | Needs a real kernel net stack + DHCP/lease story. BoxedWine is usermode; don’t fake a NIC. |
| **Host socket** (`vnet.hostConnect`) | wine-assembly, Executor MacTCP | Guest is a pc app for routing: originates at gateway `10.0.2.1`. **This is the path.** |

Rules:

- **Do not** open a private Wisp client from the Wine engine.
- Reuse **NetBackend / HostSocket** from `sdk/system/vnet/internal/host-socket.ts` + patterns in
  `apps/wine/worker/winsock.ts` and `apps/executor/mactcp-servicer.ts`.
- Patch lives in `vendor/boxedwine/patches/` (GPL). Guest Wine stays stock.
- Gate on the same Internet uplink / WAN prefs as today’s Wine.
- Blocking `recv` must heartbeat the watchdog (assembly already does this).
- Phase 1 bar: TCP connect/send/recv/close + gethostbyname/getaddrinfo
  (PuTTY-class). UDP / `select` / nonblocking as demos demand.

### 5.5 Audio — hard requirement (improve, don’t inherit)

Upstream web notes: “Improved audio… still not perfect”; MT still stutters;
demo site has hit audio index OOB. Shipping must clear that bar.

**Required path** — align with pc’s other guests, not stock Emscripten SDL
WebAudio inside the Module:

```
Guest waveOut / DirectSound / MIDI
  → Wine → OSS /dev/dsp (or BoxedWine’s mixer)
  → pc patch: PCM into SAB ring or transferable buffers
  → Worker posts planar PCM on buffer cadence
  → main: sdk/system/audio.ts ensureAudio / master gain
```

Prior art to copy (in order of closeness):

1. **`sdk/lib/linux/internal/guest-audio.ts`** — virtio-snd PCM sink → shared audio graph
   (closest “guest device → pc speaker” shape; our device is OSS/`/dev/dsp`).
2. **Executor / ScummVM workers** — buffer-cadence PCM transfer from a classic
   Worker when SDL’s in-Module WebAudio is the wrong place to run.

Work items:

- Bypass or replace `boxedwine-multithreaded-audio.js` with the explicit PCM
  bridge; share sink helpers with `guest-audio` where practical (don’t force
  virtio-snd into BoxedWine).
- Clock from the **playback** side (underrun → silence).
- Respect system mute / master gain; tear down on `onQuit`.
- Acceptance: Space Cadet / ski / waveOut demo, ST + MT JIT, no crackle;
  long session doesn’t drift.
- MIDI later if a title needs it; PCM first.

---

## 6. Work breakdown

### Phase 0 — Boot spike (framed OK, not shippable UX) ✅

- Vendor BoxedWine **26R1 ST** wasm + Wine6 FS + `ski32.zip` under
  `vendor/boxedwine/` (`yore-boot.js` embed shim).
- Dual-engine pref: `localStorage["yore.wine.engine"]="boxed"`; catalog launches
  packaged demos without VFS install.
- Worker DOM shims: `#canvas` querySelector, real OffscreenCanvas scratch
  canvases, **setTimeout-backed rAF** (native Worker rAF stalls after
  “Showing Window”).
- **Exit:** SkiFree pixels on framed canvas (`scripts/e2e/boxedwine-ski.mjs`).

### Phase 1 — Rootless GDI + vnet TCP + audio bridge

Ship blockers in one milestone (can sequence internally, but none are
“Phase 2 nice-to-haves”):

1. **`wineyore.drv` MVP** — §4.4 hooks; `/dev/yorewm`; `WineRootlessHost`;
   Wine11 FS; `native` chrome; Notepad + Solitaire as separate pc windows.
   **Host done:** `yorewm-abi.ts`, `rootless-host.ts`, `wm-servicer.ts`,
   `BOXEDWINE_YORE_WM` + `yore-wm.js`.
   **Guest sources done:** `dlls/wineyore.drv/{init,window,surface,yore_io,unix_yore}.c`
   + Makefile.in / .spec (`wineyore/BUILD.md`).
   **Guest PE shipping:** `build-fs.sh` → R2 channel `boxedwine-fs` (Wine 11.0
   + wineyore, `ensurePackageBlob`). E2E: `scripts/e2e/boxedwine-rootless.mjs`.
   X11→YORE bridge deleted.
2. **Sockets → `vnet.hostConnect`** — **done** (TCP). **UDP:** `hostUdpConnect` +
   `NetBackend.udpConnect` + `yore-net.js` SOCK_DGRAM. Select ≈ per-fd
   `bw_vnet_poll` (guest).
3. **PCM audio bridge** — **done (host + emulator):** `BOXEDWINE_YORE_AUDIO` +
   `yore-audio.js` + `audio-servicer.ts` → `guest-audio` / `sdk/system/audio.ts`.
   Acceptance demos still need a sounding title under the new path.

**Exit (partial):** TCP + UDP host + PCM + rootless host + wineyore **in the
default FS zip** (X11 bridge gone).

### Phase 2 — Product completeness

- `managed` chrome — **host supports** via `yore.wine.decorations` (needs wineyore).
- Owned popups / menus / cursors / clipboard / fullscreen — **host + ABI done**;
  guest emits once wineyore PE loads.
- Exe-folder mount + Z: + overlay — helpers + `ensureBoxedOverlay`; host SyncVfs
  SABs wired (`hostSab` / `overlaySab`); guest FS bridge still needed.
- UDP / poll — **done** (connected UDP); unbound sendto/listen still out.
- Watchdog (heartbeat quiet warn); help.md; **catalog Engine badges** (done).
- E2E: TCP + ski + ABI/audio smoke (`scripts/e2e/boxedwine-*.mjs`).
- **Exit:** dual-engine Wine app; assembly still default; BoxedWine for
  tagged / opted-in titles.

### Phase 3 — Hardening

- Layered windows deferred (owned popups cover menus for v1).
- **Fullscreen DirectDraw policy:** host `FULLSCREEN` → `maximizeWindow` (one
  maximized `.yore-window`).
- Audio MIDI / multi-stream mixing if needed — deferred.
- Multi-instance memory cap — **one** BoxedWine session (`BOXED_MAX_CONCURRENT`;
  override `yore.wine.boxedAllowMulti`).
- Optional: strip unused X11 server from BoxedWine build (after wineyore is
  default and winex11 is unused).
- GL/WebGPU — only if a real title demands it; separate design.
- Wine pin bumps.

---

## 7. Explicit non-goals

- Shipping framed-only BoxedWine as the product window model.
- X11 composite bridge as the long-term rootless design.
- Offline-only or “private Wisp client” networking (must use vnet).
- Shipping stock Emscripten SDL WebAudio without the PCM bridge.
- **Running Wine as a process on linux-wasm** (wasm32 ≠ i386; see §3.4).
- Nesting qemu-user / Box64 *inside* linux-wasm to host Wine.
- Routing Wine through Greenfield / Sommelier / virtio-wl.
- Giving BoxedWine a virtio-net NIC + DHCP lease (use `hostConnect` instead).
- Compiling WineHQ alone to wasm (still needs CPU + Unix ABI).
- qemu-user / Box64-in-browser as the first attempt.
- Post-2010 D3D in-tab promises.

---

## 8. Comparison matrix

| | wine-assembly | BoxedWine + wineyore | linux-wasm | Machines |
|--|---------------|--------------------|------------|----------|
| Role | Light Win32 HLE | **Real i386 Wine** | wasm32 Linux workstation | Full VM |
| Guest ISA | i486 interp | i386 | **wasm32** | Guest arch |
| Real Wine | No | **Yes** | No (wrong ISA) | If you install it |
| Rootless pc windows | Yes | **Yes (required)** | Yes (Wayland) | Guest desktop |
| Net → vnet | hostConnect | **hostConnect (required)** | virtio-net NIC | Guest NIC |
| Audio → `js/audio` | Proxy graph | **PCM bridge (required)** | virtio-snd / guest-audio | Guest |
| Host files | C:\ + Z:\ SyncVfs | drives + SyncVfs | 9P `/mnt/yore` | Disk / 9p |
| Payload | Tiny | ~2.3 MB + 35–50 MB FS | Kernel + image channel | Huge |
| License | MIT | GPLv2 + LGPL Wine | Kernel GPL + … | Engine-dependent |

---

## 9. Risks

1. **`user_driver_funcs` churn** — pin Wine 11; budget rebase when bumping.
2. **Surface flush performance** — copy-out may be heavy; profile before
   sharing guest pages.
3. **Popup / menu correctness** — pain center; steal lessons from
   `wayland-compositor.ts` + assembly dropdown handling.
4. **Socket semantics under soft-MMU** — blocking poll/`select`;
   nonblocking + `WSAAsyncSelect`. Start with blocking TCP; PuTTY #770 as
   assembly canary.
5. **Audio clocking** — match `guest-audio` / Executor cadence; measure under
   load.
6. **GPL patches** (`/dev/yorewm`, sockets, audio) — reapply via `patches/` on
   every fetch.
7. **JIT maturity** — pin commit; demo matrix (UI + TCP + audio) before
   Phase 1 done.
8. **Scope creep into linux-wasm** — “just put Wine on the kernel” will keep
   resurfacing; §3.4 is the standing answer. Revisit only if someone builds a
   real wasm32 PE→cpu story (they won’t soon).

---

## 10. Decision ask (updated)

1. **App shape:** dual-engine `wine` (recommended) vs separate `boxedwine` app?
2. **Default opener:** assembly remains default? (recommended)
3. **Wine pin:** Wine 11.0 FS for v1?
4. **Flush strategy:** copy-out v1 OK?
5. **Fullscreen DDraw:** single maximized pc window OK as policy?

**Not questions** (requirements): rootless via `wineyore.drv`; TCP via
`vnet.hostConnect`; improved PCM audio bridge; **not** hosted on linux-wasm.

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

**pc — seams to reuse**

- `apps/wine/wine-worker-shell.ts` — current Wine rootless host
- `apps/executor/rootless-window.ts` — seqlock compositor precedent
- `sdk/system/vnet/internal/host-socket.ts` / `hostConnect` — shared app-runtime TCP
- `js/linux/wayland-compositor.ts` — rootless toplevel→window (study)
- `sdk/lib/linux/internal/guest-audio.ts` — guest PCM → `sdk/system/audio.ts` (copy sink pattern)
- `sdk/lib/linux.ts` — virtio-net→vnet attach (contrast w/ hostConnect)
- `docs/linux.md` — linux-wasm as-built (why Wine doesn’t run there)
- `docs/vfs-sync-api-plan.md`, `.claude/rules/{workers,vendoring,sdl-emscripten,disc-packages,linux}.md`
