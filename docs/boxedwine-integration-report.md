# BoxedWine integration report — real Wine, usermode, on pc

**Status:** research / design — no implementation yet
**Date:** 2026-07-26
**Context:** pc’s Wine app today is [wine-assembly](https://github.com/vgrichina/wine-assembly)
(MIT i486 PE interpreter + Win32 HLE). Compatibility is thin even for Win95-era
apps. This report answers: what would it take to integrate **BoxedWine**
([danoon2/Boxedwine](https://github.com/danoon2/Boxedwine), GPLv2) — which runs
**unmodified 32-bit Wine** under a usermode x86 + Linux syscall shim — fully
into pc, including whether we can keep wine-assembly’s **rootless** per-window
desktop model.

**Non-goal:** booting a full Windows/Linux VM (that’s Machines).

---

## 1. Verdict

| Question | Answer |
|----------|--------|
| Does BoxedWine run a real Linux kernel? | **No.** Usermode x86 + ~180 Linux syscalls + TinyCore userspace FS. |
| Does it run real Wine? | **Yes.** Unmodified i386 Wine 3.1–11.0 as guest ELFs. |
| Can it land in a Worker like today’s Wine? | **Yes.** Emscripten wasm already exists; pc already has COOP/COEP + classic-worker SDL patterns (DOSBox, ScummVM, Executor). |
| Rootless (one pc window per HWND) out of the box? | **No.** Stock BoxedWine composites all guest windows into **one SDL “emulated desktop”**. |
| Is rootless achievable? | **Yes, with substantial display-bridge work** — Wine is already rootless-on-X11; BoxedWine emulates X11. We’d map X windows → pc `cb-window`s (Executor-style), or write a thin Wine display driver. |
| Should it replace wine-assembly? | **Not as v1.** Keep wine-assembly as the light MIT path; add BoxedWine as a second engine (same app or sibling app) for hard apps. |
| Biggest costs | GPLv2 boundary, ~35–50 MB Wine FS payload, no WebGL/D3D on web today, no host TCP on web today, rootless is a project not a flag. |

**Recommended product shape:** a dual-engine Wine app (or a separate
`boxedwine` app) that launches curated / hard PE titles into a **framed**
BoxedWine window first; treat **rootless** as a follow-on phase modelled on
Executor’s `rootless-window.ts`.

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

Key properties we care about for any replacement:

- **One process per `.exe`** (`instanceKey` = inode), Worker-isolated (#594).
- **Rootless desktop integration** — guest top-level windows are real
  `.tk-window`s; `cb.wine.decorations` = `native` | `managed`.
- **Live FS** — C:\ write-through to exe folder; Z:\ → `/Home` (Strategy C,
  `live-fs.ts` + SyncVfs).
- **Winsock → Wisp** when Internet uplink is on.
- **Clipboard** via EDIT-buffer exports (Win32 clipboard API still stubbed
  upstream).
- **MIT** interpreter + small `vendor/wine-runtime/` VC6 redist.
- **Failure mode:** missing API → `crash_unimplemented`.

Portable seams (keep): catalog UI, `pe.ts` + DOSBox handoff, SyncVfs/futex,
app lifecycle (`create` / `openFile` / `openExe` / `onQuit`), progress dialog,
watchdog patterns.

Wine-assembly-specific (do **not** force BoxedWine through these):
`wine-worker-shell.ts` hwnd protocol, WAT compile, VirtualFS wrap, audio-ops
proxy, clipboard export patches, winsock WAT imports.

---

## 3. What BoxedWine actually is

### 3.1 Stack

```
Win16 / Win32 PE
  → Wine (i386 ELF, unmodified) + wineserver (ordinary guest process)
    → Linux syscalls (INT 0x80 / clone / futex / mmap / socketcall / …)
      → BoxedWine kernel shim + soft MMU + CPU
        → X11 server (in-process) → composite into ONE SDL window/canvas
        → OSS /dev/dsp → SDL audio
        → native sockets (desktop) / stubbed ENETUNREACH (Emscripten)
```

Confirmed sources: [README](https://github.com/danoon2/Boxedwine/blob/master/README.md),
[CPUemulation.md](https://github.com/danoon2/Boxedwine/blob/master/docs/CPUemulation.md),
[VOGONS 26R1](https://www.vogons.org/viewtopic.php?t=108211),
[PR #151 WASM JIT](https://github.com/danoon2/Boxedwine/pull/151).

### 3.2 Layers (detail)

| Layer | Reality |
|-------|---------|
| **CPU** | Interpreter (all platforms); native JIT (x86/x64/ARM64 hosts); **WASM JIT** merged 2026-07 on master (`BOXEDWINE_WASM_JIT`). SSE2-class Pentium 4 default. |
| **Linux shim** | ~182 `syscall_*` handlers — enough for Wine, not a general Linux. Soft MMU with shared-memory page handlers (required since Wine 6). |
| **ELF loader** | ELF32 + `/lib/ld-linux.so.2`; Tiny Core Linux base FS. |
| **Wine** | Packaged as zip FS (`TinyCore15Wine10.0.zip`, `…Wine11.0.zip`, …). Prefix at `/home/username/.wine/`; Windows `C:` under `dosdevices/c:`. Versions **3.1–11.0** on current README. |
| **wineserver** | Normal guest process; Unix-domain sockets emulated in-process. |
| **Threads** | ST cooperative scheduler (stutter-prone) or MT host pthreads (`PROXY_TO_PTHREAD`). |
| **Display** | Stock `winex11.drv` → BoxedWine X11 server → **single** `SDL_Window` “emulated desktop”. Wine draws its own decorations (no guest WM). Default 800×600. |
| **3D (web)** | OpenGL / Direct3D / Vulkan **not supported** on Emscripten (cannot convert to WebGL per 26R1 notes). GDI / DirectDraw work (SkiFree, Pinball, Caesar 3 demos). |
| **Net (web)** | Host TCP **stubbed** (`ENETUNREACH`). wineserver Unix sockets still work. |
| **Audio (web)** | OSS→SDL→WebAudio; “improved, still not perfect”; MT still stutters. |

### 3.3 Payload (measured from 26R1 web release)

| Asset | Size |
|-------|------|
| `boxedwine.wasm` (MT) | ~2.3 MB |
| `boxedwine.js` + shell | ~0.5 MB |
| Wine 6 stripped zip | ~35.5 MB |
| Wine 11 stripped zip | ~47 MB |
| Cold load (SkiFree-class) | wasm+js + 35–47 MB FS (+ tiny app zip) |

App-specific FS shrink is possible (cache-opened-files workflow in upstream
docs) — closer to ~20 MB zipped for minimal CLI, or per-app slices.

### 3.4 License

- **BoxedWine:** GPLv2 (or later, per headers).
- **Wine inside the zip:** LGPL (Wine project).
- pc already vendors GPLv2 engines (DOSBox, QEMU, Doom, ScummVM) with
  `vendor/*/LICENSE` + `SOURCE.md`. BoxedWine fits that precedent — **not** the
  AGPL ban that blocks Puter/Mercury for Wisp.
- Practical rule: isolate under `vendor/boxedwine/`, keep a clear Worker
  boundary, ship source offer / LICENSE like the other GPL engines. Do not
  silently fold into “the MIT Wine app” without attribution.

### 3.5 Compatibility ceiling

Closer to host Wine than wine-assembly, minus CPU cost and web gaps:

- **Win16 + Win32** pre-~2010: primary focus.
- Post-2010 games: limited; newer .NET broken (Mono demos exist).
- **No 64-bit Windows** (i386 only).
- Web: GDI/DirectDraw era is the honest slice until a GL→WebGL/WebGPU path
  exists.
- Native BoxedWine reports ~20% of host CPU on Cinebench; web WASM JIT is
  ~2.5× interpreter (still far from native Wine).

---

## 4. Integration architecture for pc

### 4.1 Recommended layout

```
js/apps/wine/                    # keep catalog + pe routing + MIT engine
  engines/
    assembly/                    # today’s worker shell + guest-main (moved)
    boxed/                       # NEW — BoxedWine driver
      boxed-worker.ts            # classic Worker bootstrap
      boxed-main.ts              # Module / FS mount / run loop
      protocol.ts                # thinner contract (framed first)
      display.ts                 # canvas adopt + input (framed)
      # later: rootless-x11.ts   # X11 → multi cb-window
vendor/boxedwine/
  SOURCE.md, LICENSE, fetch.sh
  boxedwine.{js,wasm}            # ST and/or MT+JIT builds from master
js/packages/registry.js          # NEW disc/files package(s) for Wine FS zips
```

Alternative: separate app id `boxedwine` (clearer GPL boundary, Open With for
`.exe`). Same technical work; prefer **same app + engine setting** if the
catalog should stay one front door (mirrors Executor hub / Machines backends).

### 4.2 Engine selection

| Trigger | Engine |
|---------|--------|
| Default double-click `.exe` | wine-assembly (fast start, rootless, MIT) |
| Catalog demo tagged `engine: "boxed"` | BoxedWine |
| Pref `cb.wine.engine=boxed` | BoxedWine for all PE |
| Open With → BoxedWine | Explicit |
| DOS MZ | DOSBox (unchanged) |
| Future: assembly crash / unimplemented | Optional “Retry with BoxedWine” |

### 4.3 Worker & build

- **Classic Worker** + Emscripten glue (same as DOSBox/ScummVM), not the
  wine-assembly WAT path.
- Prefer **master with WASM JIT** (`make jit` / `multiThreadedJit`), not the
  26R1 interpreter-only web demos.
- **MT + pthreads** needs SAB — already satisfied project-wide
  (`dev-server.py` / `sw.js` COOP/COEP).
- INITIAL_MEMORY ~512 MB, growth toward ~3 GB on JIT builds — budget
  concurrent instances (one BoxedWine ≈ one heavy Executor).
- Vendoring: rebuild via `fetch.sh` / documented emsdk pin; never hand-edit
  wasm. Follow `.claude/rules/vendoring.md` + `sdl-emscripten.md`.

### 4.4 Display — two phases

#### Phase A — Framed (ship first)

One pc window = one BoxedWine SDL canvas (Wine virtual desktop inside).

```
boot → transferControlToOffscreen(single canvas)
     → SDL paints emulated 800×600 (or configurable) desktop
     → shell forwards pointer/keys in canvas-local coords
     → Wine-drawn decorations visible inside the frame
```

Maps cleanly onto DOSBox / ScummVM shells. Product: “Windows box” for hard
titles. **Does not** match today’s rootless Wine aesthetic — document that in
help / catalog badges (`Assembly` vs `BoxedWine`).

#### Phase B — Rootless (the hard part)

Wine already creates one X11 window per top-level HWND. BoxedWine’s X11 server
already tracks those windows (`source/x11/xwindow.cpp`, texture cache keyed by
id) but **blits them into one SDL surface**.

Rootless means stopping at the X11 layer and publishing windows to pc:

```
Wine HWND → winex11 → BoxedWine XWindow
                         ↓ (new bridge)
              view table (hwnd, frame rect, buffer, dirty, title, z)
                         ↓
              pc compositor (Executor rootless-window.ts pattern)
                         ↓
              one cb-window + OffscreenCanvas per visible X window
```

**Closest in-tree analog:** Executor’s rootless bridge
(`js/apps/executor/rootless-window.ts` + `vendor/executor` `pcbridge.cpp`) —
seqlock window table, dirty rects, input ring, identity desktop coords.

**Implementation options (pick one):**

| Option | Pros | Cons |
|--------|------|------|
| **B1. Fork X11 composite path** — when an X window maps/configures/damages, export buffer to host instead of (or in addition to) SDL blit | Reuses stock Wine; no Wine rebuild | Touches BoxedWine GPL core; menus/popups/owned windows fiddly; GL windows still special-cased upstream as “main SDL window changes” |
| **B2. Custom Wine display driver** — `winepc.drv` that calls host imports directly (like wine-assembly’s CreateWindow host API) | Cleanest ABI for pc; skip X11 | Must track upstream Wine; BoxedWine *left* custom winex11 for this reason |
| **B3. Hybrid** — framed for fullscreen/DDraw/GL; rootless for GDI apps | Matches real constraints | Two codepaths; catalog must tag modes |

**Recommendation:** Phase A framed → Phase B1 X11 bridge for GDI apps, with
fullscreen/DirectDraw staying framed (B3). Do **not** start with B2.

Rootless feature parity checklist (from today’s wine-assembly shell):

- [ ] Map/unmap → mount/close pc window
- [ ] ConfigureNotify → move/resize
- [ ] Damage → dirty blit (full buffer OK for v1)
- [ ] Title / icon
- [ ] Z-order / activation / modality
- [ ] Transient / owned popups (menus, tooltips) — dropdown float surface
- [ ] Cursors (X cursor → `css/cursors.css` map)
- [ ] `native` vs `managed` chrome (Wine CSD vs pc titlebar)
- [ ] Minimize / restore / WM_CLOSE
- [ ] Multi-monitor / desktop-sized guest screen in native mode
- [ ] OpenGL/D3D path (likely remains framed forever on web)

### 4.5 Filesystem

| Need | Approach |
|------|----------|
| Wine + TinyCore base | **Disc or files package** via `ensureDisc` / `ensurePackage` — too big for casual `vendor/` growth if we ship multiple Wine versions; emulator wasm stays in `vendor/boxedwine/`. Ondemand zip (range requests) is an upstream option if CORP hosting cooperates. |
| Per-app `C:\` | Mount exe directory (and siblings) at Wine’s `drive_c` app folder or a dedicated drive letter (`-mount` / web `app=`). Writable → SyncVfs Strategy A (`emscripten-vfs-fs.ts`), already used by ScummVM/Executor. |
| Host browse (`Z:`) | Mount `/Home` (or whole VFS) as another drive — same product idea as wine-assembly Z:. |
| Persistence | Writable overlay in `/Home/Library/Wine/Boxed/<instance>/` (registry, user files); base zip read-only. |

Do **not** reuse `live-fs.ts` (tied to wine-assembly `VirtualFS`). New adapter.

### 4.6 Audio

Use the **PCM / SDL** bridge pattern (Executor, ScummVM), not wine-assembly’s
proxy `AudioContext` opcode stream. Wire to `js/audio.ts` master gain.
Accept upstream’s “not perfect” web audio; budget time for click/underrun
fixes if demos demand it.

### 4.7 Networking

Upstream web build: sockets → `ENETUNREACH`.

Options:

1. **v1: offline only** for BoxedWine (document it).
2. **Bridge host sockets** inside BoxedWine’s `KNativeSocketObject` Emscripten
   path → existing Wisp / `vnet.hostConnect` (same seam as wine-assembly
   winsock and Executor MacTCP). GPL patch in `vendor/boxedwine/patches/`.
3. Rely on in-guest Wine + some future SOCKS — still needs a host egress.

Recommend **(2)** once framed launch works; wineserver Unix sockets already
work without it.

### 4.8 Clipboard

Wine’s real clipboard inside the guest is more complete than wine-assembly’s
EDIT-buffer hack. Bridge options:

- SDL clipboard APIs ↔ `js/clipboard.ts` (framed).
- Rootless: also track focus HWND for consistent paste targets.

Expect a small BoxedWine/Emscripten patch plus shell polling (pattern already
in `wine-worker-shell.ts`).

### 4.9 Catalog & demos

- Keep the catalog UI.
- Tag entries: `engine: "assembly" | "boxed"`, optional `wineVersion`.
- Assembly demos stay on the existing CORP proxy.
- BoxedWine demos: either reuse binaries (many are the same Win98 set) or
  point at BoxedWine’s own demo zips; install under
  `/Home/Library/Wine/Programs/<label>/` unchanged.
- Help.md: split “Assembly (light, rootless)” vs “BoxedWine (real Wine,
  framed / experimental rootless)”.

### 4.10 `.exe` ownership

Wine manifest keeps `openExts: ["exe","scr"]`. BoxedWine as secondary:

- `secondaryOpens` if separate app, **or**
- engine pref + Open With inside the same app.

Win16/NE: today sniffed toward DOSBox (imperfect). BoxedWine **can** run
Win16 — a future sniff refinement could route NE → BoxedWine instead of
DOSBox.

---

## 5. Work breakdown

Effort is characterized by **invasiveness**, not calendar time.

### Phase 0 — Spike (prove the wasm boots in our Worker)

- Build BoxedWine emscripten **JIT** target from master; vendor under
  `vendor/boxedwine/` with SOURCE.md + LICENSE + fetch script.
- Minimal classic Worker: load Module, mount Wine11 zip from `/tmp` or
  Cache, run `ski32` or notepad against OffscreenCanvas.
- Confirm COOP/COEP, audio callback, memory growth, teardown.
- **Exit criterion:** one framed window runs SkiFree/Pinball on pc desktop.

### Phase 1 — Product framed path

- `engines/boxed/` driver + thin protocol (`boot` / `status` / `exited` /
  `shutdown` / input / single canvas).
- Disc/files package for Wine FS; `ensurePackage` on first BoxedWine launch.
- Mount exe folder; writable overlay under Library.
- Catalog badges + `cb.wine.engine`; Open With.
- Watchdog / End Program (reuse shell patterns, new protocol).
- Clipboard + optional Wisp socket patch.
- E2E script (`scripts/e2e/boxedwine-*.mjs`) + help.md.
- **Exit criterion:** double-click a tagged demo → framed BoxedWine; Filer
  Open With works; CI gates green; GPL notices correct.

### Phase 2 — Rootless GDI

- Instrument BoxedWine X11 path to publish window table (Executor-like ABI).
- pc compositor (can share ideas with `executor/rootless-window.ts`; do not
  overload wine-assembly `view-open` until the ABI matches).
- `native` / `managed` chrome mapping.
- Popup/menu surfaces; cursor bridge.
- **Exit criterion:** Notepad + Solitaire feel like today’s Wine app
  (separate pc windows); fullscreen DDraw still framed.

### Phase 3 — Hardening (as needed)

- Per-app minimal FS slices (payload diet).
- GL/D3D → WebGPU exploration (large; may never match DXVK).
- NE→BoxedWine routing; assembly→boxed retry UX.
- Multi-instance memory cap / evict.
- Upstream tracking (Wine 11 → newer; WASM JIT cache in IDB).

---

## 6. What we explicitly will not do

- Boot a full Linux or Windows disk for this feature (Machines).
- Compile WineHQ itself to wasm as a PE runtime (still needs x86 + a Unix
  ABI — you’d reinvent BoxedWine).
- Expect qemu-user / Box64 / FEX to drop in — they assume a Linux host, not
  a browser; porting them is a longer path to the same shim BoxedWine has.
- Force BoxedWine through `wine-worker-shell.ts` hwnd protocol in Phase 1.
- Promise post-2010 D3D games in the browser.

---

## 7. Comparison matrix

| | wine-assembly (today) | BoxedWine framed | BoxedWine rootless | Machines (Win VM) |
|--|----------------------|------------------|--------------------|-------------------|
| Real Wine | No (HLE) | Yes | Yes | Real Windows |
| Linux kernel | No | No (syscall shim) | No | Optional guest |
| Rootless pc windows | Yes | No | Yes (after Phase 2) | Guest desktop only |
| Win16 | No (→DOSBox) | Yes | Yes | Yes (in guest) |
| Web 3D | Partial DX stubs | No | No | Guest GPU/2D |
| Web TCP | Wisp bridge | Needs patch | Needs patch | Guest NIC |
| Payload | ~230 KB wasm + tiny DLLs | ~2.3 MB + 35–50 MB FS | same | Hundreds of MB–GB disk |
| License | MIT (+ MS redist) | GPLv2 + Wine LGPL | same | Engine-dependent |
| Fit for Win98 GDI toys | Good when APIs exist | Better compatibility | Best of both (if built) | Overkill |
| Fit for installers / odd PE | Poor | Much better | Much better | Best |

---

## 8. Risks & open questions

1. **Rootless cost vs value.** Framed alone may be “good enough” if the goal
   is compatibility; rootless is what makes it feel like pc. Confirm product
   priority before Phase 2.
2. **Upstream X11 stability.** BoxedWine’s X11 emulator is young relative to
   the project; multi-window export may hit bugs winex11 assumes a real
   server for.
3. **Memory.** Multiple BoxedWine instances + Wine11 FS overlays will pressure
   32-bit wasm heaps; need a concurrency policy early.
4. **GPL surface area of patches.** Socket + rootless patches live in
   `vendor/boxedwine/patches/` and must be reapplied on fetch — same
   discipline as wine-assembly patches.
5. **JIT maturity.** WASM JIT just landed; pin a commit, run our demo matrix
   before calling Phase 1 done.
6. **Legal redistribution of demoware** — already handled for assembly demos
   via proxy; BoxedWine demo zips need the same CORP/license pass.

---

## 9. Decision ask

Before implementation:

1. **App shape:** dual-engine `wine` vs separate `boxedwine` app?
2. **v1 display:** framed-only OK, with rootless as explicit Phase 2?
3. **Default `.exe` opener:** stay assembly, BoxedWine opt-in?
4. **Wine FS delivery:** disc package on CORP host vs files package vs
   vendored single Wine11 zip in-repo (~47 MB — allowed by “vendor heavy
   engines,” but noisy)?

Suggested defaults if we want to start without another round trip:

1. Dual-engine under `wine` (catalog stays one door).
2. Framed v1; rootless Phase 2.
3. Assembly remains default opener.
4. Wine11 zip as `ensurePackage` / disc package (not in git).

---

## 10. References

**Upstream**

- https://github.com/danoon2/Boxedwine
- https://www.boxedwine.org/ · web build configuration · Linux kernel emulation page
- https://www.vogons.org/viewtopic.php?t=108211 (26R1: X11 emulation, perf)
- https://github.com/danoon2/Boxedwine/pull/151 (WASM JIT)
- https://github.com/danoon2/Boxedwine/releases/tag/26R1.0
- https://github.com/DustinBrett/daedalOS (prior art: BoxedWine in a browser desktop)

**pc**

- `js/apps/wine/` — current assembly integration
- `vendor/wine-assembly/SOURCE.md`, `vendor/wine-runtime/SOURCE.md`
- `js/apps/executor/rootless-window.ts` — rootless precedent
- `js/apps/dosbox/`, `js/apps/scummvm/` — classic SDL worker precedent
- `js/apps/machines/backends/` — multi-engine app precedent
- `docs/vfs-sync-api-plan.md` — SyncVfs strategies
- `.claude/rules/{workers,vendoring,disc-packages,sdl-emscripten}.md`
