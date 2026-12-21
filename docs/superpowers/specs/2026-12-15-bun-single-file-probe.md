# Bun single-file probe: native libraries and resources inside one executable

**Date:** 2026-12-15. **Question:** can Yore ship as one executable on our Bun
fork, with no ScriptC? "One executable" is #2266's definition
(`docs/superpowers/plans/2026-11-03-scriptc-single-file-native-desktop.md`,
Goal, Phase 5, Phase 7): it runs alone from an empty directory under
`sandbox-exec`, with no adjacent libraries or resources, no extraction to
disk, `otool -L` lists only `/usr/lib` and system frameworks, and `strings`
shows no `/Users/` path.

**Answer: yes for the hard part, with work left.** A fork Bun relinked with
static archives carries Skia/Metal, the Rust native crate, SDL3 and the RTC
stack, and `bun:ffi` calls them through `dlopen(process.execPath)` with no
dylib anywhere. A Skia frame presented through Metal from a
`bun build --compile` executable is byte-identical to the dylib build, and so is
shaped text in six scripts. The executable passes every Phase 7 check except
the `/Users/` strings. That check fails on Bun's own build paths, which every
fork binary already has, and on source paths in our libraries. The fix is
compiler path-remapping flags: verified for clang on a test file; the Rust flag
was not rebuilt here. ANGLE links statically from Yore's existing ANGLE build
and, linked into the rebased fork (`idle-wait-v3`), draws on Metal from the
same executable under the sandbox. Resources read from memory. Native addons and
dylibs embedded as files do not: Bun extracts them to `$TMPDIR`.

| Question | Answer |
|---|---|
| 1. Static native libraries reached by `bun:ffi` | **Yes**: a tiny C library and the real Skia/Metal library. |
| 2. Resources from memory, no extraction | **Partial**: files, wasm and workers yes; `.node` addons and embedded dylibs are extracted. |
| 3. SDL3, ANGLE, RTC | **Yes, all three**, linked into one relinked fork Bun (ANGLE through an `ld -r` prelink). |
| 4. Phase 7 acceptance | **Fails on one check** (`/Users/` strings); the other checks pass. |

The machine is an M1 Pro on macOS 27.0. The fork is codebutler/bun at
`8de7b3a4` (tag `idle-wait-v2`, 1.4.6-canary.1) for sections 1 to 4, and at
`414877b2` (tag `idle-wait-v3`, 1.5.0-canary.1, the fork rebased on upstream)
for the rerun with every library in section 5. Both were built by other
agents; their build trees were only read. The host load average was 60 to 114
throughout, because other agents were building Bun. Treat every timing here as
a loaded-host number, not as a comparison between builds.

The scripts are in `scripts/native/bun-single-file/`. Evidence is under
`/Users/eric/Code/standalone-check/perf/bs-probe/` and `…/bs-accept/`.

## 1. Static native libraries through `bun:ffi`

### No `bun:ffi` change is needed

Inside a `bun build --compile` executable, `dlopen(process.execPath, …)`
resolves symbols the executable itself exports. On the unmodified fork Bun,
`napi_get_undefined` and `us_loop_set_idle_wait_v2` both resolve.
(`dlopen("")` throws "Invalid library name"; `dlopen(null)` was not tried.)

Static linking therefore needs only a Bun runtime binary relinked with the
archives, with their entry points in an export list. `bun build --compile`
copies that binary and appends the `__BUN` section, as it always does.

### The relink

`relink.sh` reproduces Bun's own release link. It takes the command from
`bun scripts/build.ts --profile=release -t commands bun-profile`, which prints
the commands and writes nothing. The link is Apple ld (`-ld_new`) with
ThinLTO, `-dead_strip` and `-exported_symbols_list src/symbols.txt`
(685 symbols).

The relink adds:
- the extra archives, placed after Bun's `-licucore -lresolv`;
- a second `-exported_symbols_list`;
- `-u` for each added export;
- an LTO cache.

It then strips and ad-hoc signs, as Bun's build does. `build-probe.sh` drives the
relink and then `bun build --compile` of `single.ts`. Its steps were run by
hand on `idle-wait-v2` and the script end to end on `idle-wait-v3` (section 5).

The added inputs:
- `libbs_tiny.a` (`tiny.c`);
- `libyore-skia.a` (bindings and svg, 0.4 MB) and Skia's own archives;
- `libyore_native.a`: the Rust crate with features `input,pdfkit,macos,skia`, 25 MB of LLVM 23 bitcode, LTO'd together with Bun;
- `libSDL3.a`, built static from 3.4.16 in 51 s;
- libdatachannel, libjuice, usrsctp and Mbed TLS (second relink only);
- 24 system frameworks and `-lobjc`.

The export list holds 325 symbols:
- the 3 tiny functions;
- 258 `ys_`/`yore_`/`yp_` symbols, taken from what the reference dylib exports and intersected with what the archives define;
- 64 `rtc*` symbols.

### Results

**Tiny library.** All three calls work: `tiny.add: 42`,
`tiny.hello: hello from a statically linked library`, and `tiny.table: cafef00d`
(read from a static table). `bs_tiny_unused` was given default visibility but
left off the export list, and it is gone from `dyld_info -exports`, so
dead-stripping works as usual.

**Skia/Metal frame.** `single.ts` sets `YORE_SKIA_DYLIB=process.execPath` and
runs the existing `skia-frame-static` probe (`abi.bun.ts`, `frame.ts`). The
compiled executable printed `frame: presented`, `window: visible`,
`closed: live 0` and `rgba fnv1a: cdd3d94f`, which is the expected hash. Its PNG
(sha256 `ac65b385…`) and RGBA (sha256 `2409e292…`) are byte-identical to a run
of the fork Bun against `libyore-skia.dylib`.

**Text.** `text.ts` shapes six paragraphs through the paragraph ABI, with
Liberation Sans registered from bytes and CoreText fallback for the other
scripts:
- Latin ligatures and kerning;
- Hebrew and Arabic inside an English line, which runs ICU bidi and Arabic joining;
- English wrapped by ICU line breaking;
- Thai and Japanese wrapped at 200 px, which needs ICU's dictionary break data, since neither language puts spaces between words;
- combining marks and an emoji ZWJ sequence.

Then it paints them into a raster surface, and fails if any code point is left
without a glyph. The dylib build and the static executable print identical
layout numbers (height, baseline, longest line, rectangles, and 0 unresolved
code points in every paragraph) and identical pixels (`fnv1a 9794de88`). The
rendered image shows the Hebrew reordered, the Arabic joined, Thai broken
between words and the family emoji as one glyph. This matters because of the
ICU finding below.

**`otool -L`**, on both the relinked Bun and the compiled executable, lists:
- libicucore, libresolv, libobjc, libc++ and libSystem, all in `/usr/lib`;
- 24 frameworks under `/System/Library/Frameworks`.

Nothing else.

**Size.**

| Binary | Bytes | Against the fork |
|---|---|---|
| Fork Bun (`idle-wait-v2`) | 147,462,112 | n/a |
| + tiny, Skia, Rust crate, SDL3 (`out1`) | 157,694,976 | +10.2 MB |
| + compact unwind, + RTC (`out2`) | 160,211,520 | +12.7 MB |
| `out2` compiled with `single.ts` and its embedded files | 162,337,122 | n/a |

The 2.5 MB from `out1` to `out2` splits into 0.85 MB of `__unwind_info` (see
"C++ exceptions") and about 1.7 MB of RTC.

These figures assume the system-ICU choice (see "ICU"): none of Skia's own ICU
code or its 10.9 MB data object is in them. Keeping Skia's ICU would add that
back.

For comparison, today's Calc `.app` carries 30.3 MB of sidecar dylibs. Static
linking with dead-stripping adds about a third of that.

The fork runtime itself is 147 MB against about 62 MB for stock Bun's (the
measurements spec notes that the fork binary includes the AOT backend; what
the rest of the difference is was not examined). It dominates the single
file's size, whatever the native libraries do.

**Link time.** A relink with a cold ThinLTO cache took 418 s. One reusing the
cache took 275 s. Both ran at `nice 19` on the loaded host. That is a link
only, with no compile of Bun.

### What the link had to get right

**C++ exceptions.** Bun links with `-Wl,-no_compact_unwind`, and its strip
step removes `__eh_frame`, `__unwind_info` and `__gcc_except_tab`.

Two of the added libraries throw and catch inside themselves:
- Skia's `boundary()` wraps every ABI call in `try`/`catch`;
- libdatachannel's C API converts exceptions to error codes.

With the first relink, the frame probe's deliberate error call
(`ys_surface_canvas` on a bad handle) reached Bun's terminate handler as
"panic: A C++ exception occurred". Dropping `-no_compact_unwind`, and keeping
those three sections in the strip, fixed it. It costs 0.85 MB.

**ICU.** Skia's `libicu.a` and `libskunicode_icu.a` define the unsuffixed
`u_*`/`ubrk_*` names. 183 of them are the same names JavaScriptCore imports
from the system `libicucore`.

The added archives sit after `-licucore`, so every one of those names binds to
system ICU 78.1:
- Bun's own 183 imports are unchanged;
- Skia's 17 further calls (`ubidi_*`, `utext_*`, `uscript_getScript`, …) go to system ICU too;
- no member of Skia's `libicu.a` is loaded, its 10.9 MB `icudt78_dat` data object included;
- only 4 objects of `libskunicode_icu` are linked.

This differs from the dylib build, where Skia carries its own ICU 78. The text
check above shows identical shaping today. System ICU changes with the macOS
release, though, while the dylib build's does not, so text could drift on
other macOS versions.

The alternative is to keep Skia's own ICU static. That needs a renamed copy
(ICU's `U_ICU_VERSION_SUFFIX` renaming), not merely a link order, because the
names collide with JavaScriptCore's.

**Other collisions** (checked with `llvm-nm` against everything Bun defines):
- The Rust crate brings a second Rust std. Its only effect is one duplicate `_rust_eh_personality` warning.
- Nine compiler-builtins duplicates (`___divti3` and the like) and some libc++ inline instantiations are weak or ODR duplicates.
- RTC overlaps Bun only on libc++ inline symbols.
- Mbed TLS uses its own prefix, so it cannot collide with Bun's BoringSSL.

**Exports.** `SDL_*` was not exported. The frame used SDL internally through
`yore_` functions. SDL audio through `bun:ffi` (`sdk/platform/native/audio/sdl.ts`)
would need its symbols added to the list. Any FFI surface has to be in the list
or dead-stripping drops it.

## 2. Resources

`single.ts` imports files `with { type: "file" }`, which Bun embeds as
`/$bunfs/root/<name>-<hash>.<ext>`.

**Read from memory with no extraction:**
- `Bun.file().bytes()` and `readFileSync` of an embedded font (40,984 bytes either way);
- `statSync` and `readdirSync` of `$bunfs`;
- `WebAssembly.instantiate` of embedded bytes;
- `WebAssembly.compile` of the embedded 1.1 MB `ghostty-vt.wasm` (217 exports);
- a Worker given as a second entry point, which runs from `file:///$bunfs/root/worker.js`.

A resources-only probe (`res-exe`, 148.8 MB) ran under the write-denying
sandbox with zero write calls and no new files. Its only opens under `/Users`
were the ancestor directories of its own path.

**Extracted:**
- An embedded `.node` addon is written to `$TMPDIR/.bun-501-<hash>.node` before Bun loads it.
- So is an embedded dylib opened with `bun:ffi` `dlopen`, as `.dylib`.
- Under the sandbox the write fails (`openat-write …node -> -1 Operation not permitted`), and the load fails with `ERR_DLOPEN_FAILED`.
- With `TMPDIR` inside the profile, the extraction succeeds and the file is left behind after exit.

So native code must be linked in (section 1). It cannot be carried as an
embedded file.

**Skia needs no file paths.** Fonts are registered from bytes
(`ys_fonts_register`) and images are decoded from bytes, so embedded resources
reach it as `Bun.file(…).bytes()`.

**How the writes were traced.** `fs_usage` needs root, which was not
available. `log show` returned nothing, and the SBPL `trace` directive does
not work on this release. `fswatch.c` is a `DYLD_INSERT_LIBRARIES` interposer
over the open, mkdir, rename, unlink, temp-file and clone calls, including
the `$NOCANCEL` variants Bun calls directly.

`sandbox-exec` strips `DYLD_*`, so the tracer is passed through `/usr/bin/env`
inside the sandbox. The tracer only logs calls made through libc in this
process. The proof that nothing was extracted is the kernel sandbox denying
writes, plus the run and profile directories being unchanged afterwards.

## 3. SDL3, ANGLE and the RTC stack

**SDL3: yes.** It builds static with `-DSDL_SHARED=OFF -DSDL_STATIC=ON`
(4.6 MB archive) and was linked into the probe; the frame's window is SDL's.
Licence: zlib.

**RTC: yes.** libdatachannel v0.24.6 (`-DUSE_MBEDTLS=ON -DNO_MEDIA=ON
-DNO_WEBSOCKET=ON -DBUILD_SHARED_LIBS=OFF`, as `build-rtc.mjs` already builds
it), libjuice, usrsctp and Mbed TLS 3.6.7 linked into the second relink. Through
`bun:ffi` from the compiled executable:
- `rtcGetLocalDescription` on an invalid id returns `-1`, with the exception caught inside the library;
- a peer connection and a "probe" data channel are created;
- the generated offer carries an `a=fingerprint:sha-256` line and an `m=application … webrtc-datachannel` line.

This exercised libdatachannel's C API directly. The product reaches RTC
through `yore-native`'s `rtc` feature, which the linked `libyore_native.a` did
not include. Building the crate with that feature into the same archive is
the remaining step.

Licences: libdatachannel and libjuice MPL-2.0 (file-level copyleft, which
static linking does not extend to our code); usrsctp BSD-3; Mbed TLS
Apache-2.0.

**ANGLE: partial.** No extra ANGLE build is needed. Yore's cached gn build
(`out/YoreMetal`: Metal only, `is_component_build=false`) already holds every
object the static form needs, because they are the link inputs of
`libGLESv2.dylib`'s ninja rule: 253 objects plus 10 archives (`libangle_common`,
`libtranslator`, Chromium zlib and others).

ANGLE's own `libEGL_static`/`libGLESv2_static` gn targets are not the way in.
They built in 4 min 31 s at `-j 2` (17 ninja steps, in a cloned out dir since
removed), but they are not complete archives: `libGLESv2_static.a` is 99,792
bytes and holds only the entry points.

`link-angle.sh` reads the dylib's inputs from `out/YoreMetal` (reading only)
and folds them with `ld -r` into one object, `angle-all.o` (8.2 MB), in about
10 s. Only libGLESv2's 115 `EGL_*` and 827 `gl*` entry points stay external.
Then it links `angle-static.c` against that object.

Result:

```
angle.egl: 1.5
angle.renderer: ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Version 27.0 (Build 26A428))
angle.version: OpenGL ES 3.0 (ANGLE 2.1.1 git hash: 6dab7c7e742b)
angle.pixel: 51,102,153,255
```

That is a GLES 3 context on Metal and a cleared pixel read back. The executable
is 3.7 MB and links only system frameworks, against 5.8 MB for the two ANGLE
dylibs.

Linked into the fork Bun with the other libraries, the same check runs from
the compiled executable through `bun:ffi` (section 5). Three findings shape that
link:

- **Why the `ld -r` prelink is needed, not just helpful.** ANGLE's inputs are loose objects, so every one is loaded. One of them, `obj/xxhash/xxhash.o`, defines `_XXH32`, which Bun also exports: that would be a duplicate-symbol error. ANGLE also carries Chromium zlib, whose 117 `Cr_z_*` symbols Skia's archives define too; two zlib revisions silently mixing is the worse failure. Folding ANGLE into one object with only the GL/EGL entry points external makes both impossible. ANGLE's 13 overlaps with Bun and 377 with Skia, Rust and SDL disappear, leaving only the 942 `EGL_*`/`gl*` names, none of which Bun, Skia, the Rust crate, SDL or the RTC libraries define (checked with `comm` against each symbol list).
- **Use the `EGL_*` names.** `libEGL_static`'s `egl*` functions are hidden-visibility forwarders, so they cannot be exported. The prelinked object exports libGLESv2's own `EGL_*` names, which is libGLESv2.dylib's real ABI. Yore's loader `dlsym`s `egl*` from libEGL and must use the `EGL_*` names when ANGLE is linked in.
- **The loader change.** That loader is `sdk/platform/native/yore-native/src/webgl.rs`: `dlopen` of `libEGL.dylib`/`libGLESv2.dylib` at lines 407–418, `dlsym` at line 213, and an existence check at line 1804. It needs a linked mode that resolves from the executable. The crate's `webgl` feature was not in the linked archive; the probe called the `EGL_*`/`gl*` entry points from TypeScript directly.

Licence: BSD-3, plus Chromium zlib (zlib) and xxhash (BSD-2).

**Nothing found that cannot be linked statically.** The cost is the linking
and the `bun:ffi` glue. The licences add one obligation the product already
has: Bun statically links JavaScriptCore (LGPL-2.1), which applies to every Bun
standalone binary, single-file or not.

The other licences are BSD-3 (Skia), Unicode (ICU, when Skia's own is used),
FTL (FreeType), MIT (HarfBuzz) and BSD (the image codecs). Wasmtime (Apache-2.0)
was not addressed here.

## 4. Phase 7 acceptance

(Run on the `idle-wait-v2` probe without ANGLE. Section 5 repeats it on
`idle-wait-v3` with ANGLE linked in, with the same results.)

`acceptance.sh <exe> <work dir>` makes the plan's steps mechanical:
1. Copy the executable alone into an empty run directory.
2. Write a sandbox profile that denies:
   - writes everywhere except a fresh profile directory and the tty devices;
   - reads of the repo, `~/.paseo`, `~/.bun`, `~/.cargo`, Yore's caches and application support, `/opt/homebrew`, the executable's source directory, and everything in `DENY_READ`.
3. Run with `HOME` and `TMPDIR` inside the profile and the tracer loaded.
4. Check the exit status, the writes, the run directory, `otool -L` and `strings`.

For this run, `DENY_READ` also covered the pc checkout, the ScriptC evidence
tree, the Bun build tree, the probe scratch directory and the SDL source.

Against `single3` (`out2` Bun with `single.ts`, 162.3 MB):

| Check | Result |
|---|---|
| Runs alone, exit 0 | **Pass**: 7 s. Every section printed; the window presented (`frame: presented`, `window: visible`), with the expected frame hash. |
| No writes outside the profile | **Pass.** 84 write calls. 3 are the probe's own output, inside the profile (one `mkdir`, two files). 80 are Metal's shader cache, `…/C/com.apple.metal/…/functions.list` and `libraries.list` under the per-user `/var/folders` cache, all denied, and the frame still drew. 1 is `com.apple.IntlDataCache.le` (ENOENT). |
| No extraction, run directory unchanged | **Pass.** The run directory holds only the executable. The profile holds only `out/single.png` and `out/single.rgba`. |
| Reads | The only opens under `/Users` outside the run and profile directories were ancestor directories and AppKit's `~/Library/{Autosave,Input,Keyboard}` lookups. |
| `otool -L` | **Pass**: only `/usr/lib` and system frameworks. |
| No `/Users/` strings | **Fail**: 163 occurrences (43 distinct). |

The Metal cache writes are not ours. Any Metal app writes them to the per-user
cache directory, which `TMPDIR` does not redirect. They are reported here as
attempted, denied and harmless, not as a pass with no writes at all.

### Where the `/Users/` strings come from

| Source | Count | Fix |
|---|---|---|
| Bun itself: WebKit headers in `~/.bun/build-cache`, from assertion macros | 62 | `-ffile-prefix-map` in the fork's build |
| Bun itself: `src/jsc/bindings/helpers.h` and `codegen/cpp.rs` in the build tree | 5 | `-ffile-prefix-map` for the C++ header, `--remap-path-prefix` for the Rust file, in the fork's build |
| libdatachannel lambda names in `__PRETTY_FUNCTION__` (`lambda at …/Yore Native/rtc/src/…`) | 89 | `-ffile-prefix-map` on the RTC build |
| Rust panic locations in `~/.cargo/registry` | 7 | `--remap-path-prefix` in the crate build |

The unmodified fork Bun already has the first 67. They are in every fork
binary, single-file or not.

`-ffile-prefix-map` does cover lambda names. A five-line test compiled from an
absolute path printed `lambda at /Users/…/lam.cc:3:26` without the flag and
`lambda at /src/lam.cc:3:26` with it, leaving zero `/Users/` strings. The Rust
flag is standard; it was not rebuilt here.

## 5. Rerun on `idle-wait-v3` with every library

Once `bun-upstream-sync` had built the rebased fork (`idle-wait-v3`,
`414877b2`), `build-probe.sh` ran end to end against its release tree. It
relinked with the tiny library, Skia, the Rust crate, SDL3, the RTC stack and
ANGLE's prelinked object, then compiled `single.ts`. The script exited 0.

- **The link line is unchanged.** `-t commands` on `414877b2` prints the same link as on `8de7b3a4`, apart from paths, so `relink.sh` needed no change.
- **One warning only.** The link printed a single warning: a duplicate `_rust_eh_personality`, between the Rust std now in Bun itself (its allocator moved to Rust upstream) and the crate's own. This is the same harmless warning the `idle-wait-v2` link printed.
- **1,267 exports:** 3 tiny, 258 Skia, 64 RTC and 942 ANGLE.
- **Link time:** 650 s with a cold ThinLTO cache, at load 30 to 60.
- **Size:** the relinked Bun is 161,697,104 bytes against 144,686,080 for the `idle-wait-v3` release, +17.0 MB. That includes 0.9 MB of `__unwind_info` and all of ANGLE and RTC. The compiled probe is 163,831,410 bytes.

`acceptance.sh` on that executable, with the `idle-wait-v3` build tree added to `DENY_READ`:

| Check | Result |
|---|---|
| Runs alone, exit 0 | **Pass** in 3 s. Tiny library, resources, wasm, worker and RTC all as in section 4. `angle.egl: 1.5`, `angle.renderer: ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, …)`, `angle.pixel: 51,102,153,255`. Frame presented with hash `cdd3d94f`, window visible, `closed: live 0`. |
| No writes outside the profile | **Pass.** 84 write calls. 3 are the probe's output in the profile. 81 were denied: Metal's shader cache and `com.apple.IntlDataCache.le`. |
| Run directory unchanged, nothing extracted | **Pass.** |
| `otool -L` | **Pass:** 30 entries, all under `/usr/lib` or `/System/Library/Frameworks`. |
| No `/Users/` strings | **Fail:** 153 occurrences. 57 are already in the `idle-wait-v3` release itself (53 WebKit headers, 4 build-tree paths). 89 are RTC lambda names and 7 are cargo registry paths, the same as in section 4. |

`text.ts` compiled with this Bun prints the same layout numbers and pixels as
the dylib build (`fnv1a 9794de88`).

## Cost of a single-file Calc on the fork Bun

Calc today is a 72 MB executable plus three dylibs and 2,608 resource files:
- `libyore-skia` (27.2 MB) and `libSDL3` (2.8 MB): **statically linked and proven here**;
- `libyore-yoga` (0.3 MB): **not touched**. `scripts/native/scriptc/yoga/build-dylib.mjs` compiles plain C++ units to objects and links them with `-shared`; an `ar` of those objects is the static form;
- the 2,608 resources: **mechanism proven, not migrated**.

Calc's bundle carries neither ANGLE nor RTC.

Rough estimate, one agent, about two weeks of work plus build-machine time:

1. **A generic link option in the fork, about 2 days and one release build.**
   - Extra link inputs plus an extra exports file.
   - Compact unwind and the unwind sections kept when asked.
   - `-ffile-prefix-map` for Bun's own sources and the WebKit headers.
   - It lands on codebutler/bun on top of `idle-wait-v3`. It mentions no Yore symbols; the exports file comes from the caller.
   - Without it, every app build relinks Bun with `relink.sh`, which is about 5 minutes with a warm LTO cache, and its command line is pinned to one Bun commit.
2. **The static archives in pc's build, about 1–2 days.**
   - `libyore-skia.a`, `libyore_native.a`, `libSDL3.a` and a Yoga archive. The first three are already produced by `skia-frame-static/build.mjs`.
   - Prefix maps added to each.
   - An export list generated from the ABI declarations, as `build-probe.sh` does.
3. **The loaders, about 1 day.** The Skia, SDL and Yoga `bun:ffi` loaders resolve from `process.execPath` when the libraries are linked in, instead of from `Resources/native`. SDL audio's symbols join the export list.
4. **Resources, about 2–3 days.**
   - `build-app.ts` and `bun-launcher.ts` read 2,608 files from `Resources/app` by path. They become embedded files with a generated import manifest, and the resource reads go through it.
   - Only the icons Calc uses should be embedded (the whole set is 2,471 files, 13.6 MB), and the unused `ghostty-vt.wasm` dropped.
5. **Acceptance, about 1 day.** `acceptance.sh` on the real Calc, including text and input. It needs a window and Metal, so it is a local check, not CI.

**Blockers and risks, in order:**
- **Text on other macOS releases.** Skia's ICU calls bind to system ICU (section 1). Identical today; untested elsewhere. The alternative is a suffix-renamed static ICU, which adds about 11 MB of ICU data plus the code.
- **The fork link option** does not exist yet. `relink.sh` stands in for it, and works on both `idle-wait-v2` and `idle-wait-v3`.
- **Size.** A single-file Calc should come to about 145–147 MB of fork runtime (`idle-wait-v3` is 144.7 MB), 13 MB of native code, about 10 MB of JavaScript and about 5–18 MB of resources: about 175–190 MB, against 117 MB for today's stock `.app`. Almost all of the difference is the larger fork runtime, not this approach.
- **No native addons or dylibs as embedded files** (section 2), so anything that cannot be built as a static archive cannot ship in the single file. Nothing found so far is in that position.

## Scripts

All are in `scripts/native/bun-single-file/`; each says its usage in its header.

| Script | Purpose |
|---|---|
| `relink.sh` | Relinks a finished fork-Bun release build with extra archives and an exports file. Its link line mirrors Bun `8de7b3a4` and `414877b2` (identical apart from paths); check it against `-t commands` on another commit. |
| `build-probe.sh` | Builds the archives' export list, relinks and compiles `single.ts`. Run end to end on `idle-wait-v3` (section 5). |
| `single.ts`, `worker.ts`, `tiny.c`, `assets.d.ts` | The probe: tiny library, resources, wasm, worker, RTC, ANGLE and the Skia frame. |
| `text.ts` | Paragraph shaping parity between the dylib and the static build. |
| `angle-static.c`, `link-angle.sh` | ANGLE prelink and the GLES-on-Metal check. |
| `fswatch.c`, `acceptance.sh` | The write tracer and the Phase 7 acceptance run. |
