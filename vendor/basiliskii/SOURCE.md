# vendor/basiliskii

Basilisk II (68k Mac II / Quadra) emulator for the Machines app's `basiliskii`
backend. The engine runs **off the main thread** in a Web Worker via
`js/wasm-worker/basilisk-{protocol,worker,host}.ts`.

## Files

| File | What | Provenance |
|---|---|---|
| `BasiliskII.mjs` | Emscripten glue — ES6 module, `export default emulator()`, `ENVIRONMENT=worker` | Imported from `mihaip/infinite-mac` @ `e5e749e7a5c20a02d2abf3746a13391ea855ab27` → `src/emulator/worker/emscripten/BasiliskII.js` |
| `BasiliskII.wasm` | Built engine (sha256 `edc5fbb8801c4727f3bd316a279fcd04417ebe4cbd54ae934cf0245dd63115f0`, ~1.7 MB) | Rebuilt from macemu pin + `patches/0001-ether-forward-all-destinations.patch` + `patches/0002-extfs-empty-fork-physical-length.patch` (see "The ExtFS physical-length patch") |
| `Quadra-650.rom` | Quadra 650 ROM, 1048576 B (sha256 `05ad753fb594e656cf078023ec189e09e2a7655a780de993b75b8c51ed6b09ca`) | Infinite Mac `src/Data/Quadra-650.rom` |
| `System-7.5.HD.dsk` | Bootable System 7.5 HD, 41943040 B (sha256 `b0bf55891e10c0c31c7457bcb7127582572a12f9800a7d31b4c9037e93828c0e`) | Infinite Mac `Images/System 7.5 HD.dsk`, unchanged |
| `System-7.5.HD.appletalk-layer.cbhd` | First-boot layer: the 42 4 KiB blocks one session with AppleTalk set Active changed, 172216 B (sha256 `2aefd8d061da24639b4c9ef8e6b14f3f39223fd7e784b07384308a9ed2ceef76`). Stock + layer = the prepared image, sha256 `cf0ebd3434516e847c766fc48a3925547842115fbe558722165e3614625c2690` | Ours; see "The AppleTalk layer" |
| `Infinite-HD.dsk` | Stub library volume, 5242880 B (sha256 `8dfbe3d74985296d1a9cc24836b7681d3e999ff5d57f48a21c964d3b27e99b45`) | Infinite Mac `Images/Infinite HD.dsk` — satisfies the desktop alias on System 7.5 |
| `build.sh` | Rebuild recipe from `mihaip/macemu` (`infinite-mac-kanjitalk755`) | See below |

Engine C++ source pin: `mihaip/macemu` @ `b8f4eb889d507551b57090c48f41c8de1db73ed8`
(`infinite-mac-kanjitalk755` branch — Wasm port of kanjitalk755/macemu).

## Why the HD is vendored (not a disc package)

The System 7.5 image is 40 MB — large for a floppy-style Mini vMac asset, but
well within the repo's existing heavy-vendor posture (QEMU engines alone are
~81 MB). No CORS+CORP host serves Mac disks under our COEP `require-corp`, so
streaming is not an option. A later move to `ensureDisc("mac-system75")` is
fine; v1 vendors the bytes next to the engine so cold boot works offline with
zero CORP publish step.

## The AppleTalk layer

The stock image boots with AppleTalk Inactive even when parameter RAM says
Active: about four seconds into boot the Assistant Toolbox extension restores
a saved SPConfig of 0x22 (port B asynchronous, the Chooser's "Inactive") from
`Assistant Toolbox Prefs`. The guest rewrites that preference only on its own
clean Shut Down.

The disk stays Infinite Mac's image byte for byte. What we add is a layer:
the profile's `diskLayer` names `System-7.5.HD.appletalk-layer.cbhd`, a CBHD
of the blocks one guest session changed. A machine with no saved disk overlay
(a new one, or after Reset Hard Disk) boots stock + layer, and the layer's
blocks are marked dirty so its first save holds them. A machine with a saved
overlay boots stock + its overlay exactly as before; it never sees the layer
(`bootDiskImage`, `sdk/lib/emulator/disk-overlay.ts`).

### How the prepared image was made

2026-11-12, pc at `3da822799` plus this PR's guest-Shut-Down handling
(Machines saves the disk when the guest turns itself off). A new Machines VM
(no saved disk, no saved PRAM, empty host clipboard), driven by hand in
agent-browser:

1. Start; wait for the Finder.
2. Apple menu ▸ Chooser ▸ AppleTalk **Active**; OK on "Please make sure that
   you are connected to an AppleTalk network."
3. Close the Chooser. Close the System Folder window (the stock image opens
   it at every start; the Infinite HD window is opened by the alias in
   Startup Items and lives on that volume, so it stays).
4. Special ▸ Shut Down. Machines saves the overlay when the guest powers off.
5. Outside the page: stock + that overlay (`applyDiskOverlay`) is the prepared
   image; `bun scripts/build-disk-layer.ts System-7.5.HD.dsk prepared.dsk
   System-7.5.HD.appletalk-layer.cbhd` keeps the blocks that differ from
   stock (deterministic; it prints the rebuilt sha256).
   `apps/machines/backends/basiliskii-disk.test.ts` checks stock + layer
   against the prepared sha256 above.

Nothing else was set: no File Sharing, Users & Groups, owner or Macintosh
name. The prepared image is unmounted cleanly (MDB `drAtrb` bit 8 set) and has
no `Shutdown Check` file, so it boots without the improper-shutdown alert.
Dates are whatever the guest's clock wrote.

### What the layer changes, file by file

Sector diff mapped to files and resources with an HFS catalog reader, compared
with a control (a new VM that only booted and shut down):

- Changed by the preparation:
  - `System Folder:Preferences:Assistant Toolbox Prefs` — `pref` 128: `22` → `21`
    (port B AppleTalk). The point of the layer.
  - `System Folder:Apple Menu Items:Chooser` — the Chooser's own resource
    fork: a new `clst` -15904 (its cached list of Chooser devices, 16328 B, one
    new 16-block extent) and its `DLOG` -15904 window position.
  - `System Folder:System` — a new `STR ` -8192 "ImageWriter": the Chooser
    records the current printer driver's name when it opens (none was chosen;
    ImageWriter is the default it already used).
  - MDB: `drFndrInfo[2]` 54 → 0 (the System Folder window no longer opens at
    startup), free-block count −16, write count, modification date; one
    volume bitmap sector (the Chooser's 16 blocks); the catalog records of the
    files above (lengths, extents, dates).
- Written by every boot (also in the boot-only control): modification dates of
  MacTCP, MacTCP DNR, Printer Share, Apple Menu Options, Macintosh Easy Open,
  CloseView and WindowShade preferences and Users & Groups Data File (resource
  maps rewritten, a few timestamps, one B-tree node of Users & Groups Data File
  rewritten by the File Sharing extension at startup); `Apple Menu Options
  Prefs` (recent items and a saved 640×480 screen rect); the Startup Items
  alias "Infinite HD"; the Recent Applications alias "Stickies" (re-created
  when Stickies starts from Startup Items); 15 free 1 KiB allocation blocks
  that now hold a stale copy of MacTCP DNR code (free in the bitmap).

To prepare it again, boot stock + this layer, repeat the steps with whatever
else is wanted, and rebuild the layer from stock and the new prepared image.
Machines that already have a saved disk keep theirs.

## The ExtFS physical-length patch

`patches/0002-extfs-empty-fork-physical-length.patch` (2026-11-12). ExtFS
reported a fork's physical length as `(size | (AL_BLK_SIZE-1)) + 1`, so an
empty fork claimed one whole 16 KB allocation block. The B-tree Manager sizes
a new tree to the physical length it is given: System 7's File Sharing creates
an empty "AppleShare PDS" on every writable volume, built a 32-node tree in
space the host file never held, read it back as invalid, deleted and
recreated it three times and gave up with "File sharing could not be
enabled". The patch reports whole blocks and none for an empty fork; the
B-tree Manager then calls Allocate and SetEOF and the host file grows to the
tree's size. Measured with an engine trace of every ExtFS call (the guest's
own calls, results and the PDS bytes), and A/B'd on a build of the pin plus
0001 plus this patch alone (ExtFS mounted, no other extra volume: Start fails
without it, File Sharing is on with it).

The rebuild used emsdk 4.0.22 in an Ubuntu 24.04 container (Infinite Mac's
Dockerfile minus Rust). Rebuilding the pin plus 0001 alone there gives a glue
byte-identical to `BasiliskII.mjs` and a wasm that differs from the one
previously recorded here (`1361b0b5…` against `569e9e2a…`) in five bytes, all
in the string `__DATE__` compiles in (`Jul 27 2026` against `Nov 12 2026`).
The shipped engine therefore differs from the previous one by 0002 and its
build date only.

## ROM / disk redistribution

Apple-copyrighted ROM and System software, vendored under the same
widely-followed posture as infinitemac.org and Mini vMac in this repo.

## Rebuilding the engine

```sh
bash vendor/basiliskii/build.sh
```

Requires Docker (Infinite Mac's `macemu_emsdk` image) or an equivalent
Emscripten toolchain. The script clones `mihaip/macemu` at the pin above,
runs `_embootstrap.sh` → `_emconfigure.sh` → `make` in
`BasiliskII/src/Unix`, and copies the ES6 glue + wasm here. Prefer rebuilding
over hand-editing the committed binary.

## workerApi surface (what the C++ JS glue calls)

From `BasiliskII/src/Unix/JS/*.cpp` + `timer_unix.cpp`:

- **video:** `didOpenVideo(w,h)`, `blit(ptr,len)` (RGBA; `len===0` = no-change)
- **input:** `acquireInputLock(instructionCount?)`, `releaseInputLock()`,
  `getInputValue(addr)`, Infinite Mac `InputBufferAddresses` layout
- **idle:** `idleWait()→bool`, `sleep(timeSeconds)`
- **disks:** `open/size/read/write/close`, `isMediaPresent`, `isFixedDisk`, `eject`
- **audio:** `didOpenAudio`, `enqueueAudio`, `audioBufferSize` (s16le mono @ 22050)
- **ether:** `etherSeed`, `etherInit`, `etherWrite`, `etherRead` (RX via SAB ring;
  TX via `postMessage` → vnet). Engine patch
  `patches/0001-ether-forward-all-destinations.patch` removes Infinite Mac's
  `0xb2`-only unicast filter so IP traffic to the gateway MAC works.
- **clipboard:** `getClipboardText` (SAB JSON), `setClipboardText` → host
- **CD-ROM:** prefs `cdrom /cdrom0` + removable `disks.*` slot; insert/eject
  via CD control SAB drained in `idleWait`

Boot: MEMFS `prefs` + `/rom` + ExtFS seed under `/Shared`; disk bytes in a
SharedArrayBuffer served via `disks.*`; `Module.arguments = ["--config", "prefs"]`.

## Disk persistence

Guest writes go into the shared disk SAB. A side dirty-bitmap SAB (1 bit per
4 KiB block) records which blocks changed. `saveDisk()` packs those into a
CBHD overlay (`js/apps/machines/disk-overlay.ts`); boot applies the overlay
onto the pristine vendored `.dsk`.
