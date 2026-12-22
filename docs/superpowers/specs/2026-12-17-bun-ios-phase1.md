# Bun `--aot` on iOS, phase 1: the runtime

Date: 2026-12-17. Base: `origin/main` at `573d10567f`. No product code changed.
Scratch and logs: `/Users/eric/Code/standalone-check/perf/bi-*`. Reusable
scripts: `scripts/native/bun-ios/`.

Follows [the AOT iOS probe](2026-12-15-bun-aot-ios-probe.md), which answered
"can the Bun runtime build for iOS?" with "no, not attempted", and [the
single-file probe](2026-12-15-bun-single-file-probe.md), which showed
`bun:ffi` reaching statically linked code through `dlopen(process.execPath)`.
Phase 1 is the runtime alone: no Yore UI.

## Result

| # | Step | Result |
|---|---|---|
| 1 | JavaScriptCore for iOS with the AOT backend | **Yes; runs on the Simulator, builds for the device.** `jsc` and `testaot` build for `arm64-apple-ios18.0-simulator`, and `jsc` for `arm64-apple-ios18.0` (`testaot` was not built for the device). With 3 small fork changes, the AOT runtime description (1178 layout facts plus the header) is byte-identical to macOS's. |
| 2 | Bun runtime for iOS | **Yes, Simulator.** `bun-profile` links for the Simulator and runs `bun --revision`, scripts, workers, sockets, sqlite, Intl and wasm with the JIT off. The Rust side needed one mechanical sweep. It also links for the device (`arm64-apple-ios18.0`, every import present in the iPhoneOS SDK) but has not run there. |
| 3 | `--compile --aot` → signed `.app` → `simctl launch --console` | **Yes, Simulator.** The **macOS** release Bun compiles the program ahead of time into the iOS template. The `.app` prints the probe's result, calls a statically linked C function through `bun:ffi`, and runs wasm, all with the JIT off. For the device, the same program compiles into a device executable and `.app`, after one fork fix to Bun's Mach-O writer. |
| — | On a device | **Not run: no device attached** (`devicectl list devices` lists only the Simulator). The device `.app` is not signed: no usable identity and profile. See "Device". |

The approach that made step 3 cheap: **iOS needs no AOT cross-compiler.**
`bun build --compile --aot --compile-executable-path=<template>` refuses a
template unless four things match the compiling Bun: its revision, its
builtin-modules stamp, its ENGINE record and its BUILTIN_TABLE record
(`check_template` → `find_difference`, `src/runtime/cli/compile_command/build.rs`).
The ENGINE record holds the target's CPU features, architecture, platform
(`Darwin` for every Apple OS) and 1178 object-layout facts. Making an iOS
JavaScriptCore describe itself exactly as the macOS one does lets the
existing macOS Bun compile for it, unchanged, for the Simulator. The device
template needed one change on the compiler side (`b490720349`, below).

## The forks

Both are on branches named `bun-ios`. Neither fork's `main` and none of the
`idle-wait-*` tags were touched. Nothing in either fork mentions pc or Yore.

**`codebutler/WebKit`** (forked from `oven-sh/WebKit` for this). Base:
`cf78d39ec4`, Bun's `WEBKIT_VERSION`.

| Commit | What |
|---|---|
| `ecede52ecc` | `FastJITPermissions.h`: iOS has no `pthread_jit_write_protect_np`, so the unsupported path is taken. `CPUFeatureSet.h`: a non-Cocoa iOS build assumes FRINT and SHA3, as macOS does. `PlatformHave.h` and bmalloc's `BPlatform.h`: effective address width 47 (the macOS value) for a non-Cocoa iOS build. |
| `26b55729bd` | FFI stubs on iOS used `vm_` calls; superseded by the next commit. |
| `679d0383a6` | `MachVMSPI.h` declares the `mach_vm_*` calls on iOS (in `FFIStubs.cpp`, `AOTImageLoading.cpp` and `OSAllocatorPOSIX.cpp`). The SDK refuses `<mach/mach_vm.h>`, but libSystem exports the calls. `HAVE(READLINE)` is off on iOS. |
| `9fb75e204d` | The AoT compiler compiles an image's WebAssembly modules one at a time, releasing each one's compiler state before the next, so a build's peak is its largest module's, not the sum (codebutler/WebKit#1). This one changes the macOS compiler, not the iOS template. |
| `d7f9393a2e` | B3's CSE prunes the Phis of a load it eliminates across blocks to the blocks where it is live, and a procedure spends at most 2^20 such live blocks. QEMU's Asyncify functions had made 13 million Phis in one procedure and crashed the compiler (codebutler/WebKit#1, #2920). Also a compiler change. |

The checkout is shallow and blobless. Its `git push` tried to fetch half of
WebKit's history, so the branch was pushed through the GitHub API with
identical trees, authors and dates, and so identical SHAs
(`bi-scripts/api-push.py` in scratch).

**`codebutler/bun`.** Base: `414877b2d9` (`idle-wait-v3`).

| Commit | What |
|---|---|
| `fe8dad336a` | Build: `--profile=ios-simulator` and `--profile=ios` (`applePlatform`). They use the same clang and Apple ld, the iOS SDK, `--target=arm64-apple-ios18.0[-simulator]`, Rust's `aarch64-apple-ios[-sim]` with `IPHONEOS_DEPLOYMENT_TARGET`, and Xcode's `libclang_rt.ios[sim].a`, because iOS's libSystem does not export `___clear_cache`. They need `webkit=local`. Nothing is run on the host. MIG reads `mach_exc.defs` from the macOS SDK, which the iOS SDKs do not ship. |
| `924e9d6730` | Rust: `target_os = "macos"` → `target_vendor = "apple"` in 104 files (560 sites), mechanically. |
| `2746b26dad` | No TinyCC on iOS (as on Android and FreeBSD). |
| `f2d7eeed8b` | C++: JIT off by default on iOS; `process.config` and CPU-feature probing take the Darwin paths; the orphan tracker is a no-op; `Bun.secrets` skips `SecAccess`. |
| `8eebe4c327` | iOS builds get their own build directory (`build/release-ios[-simulator]`). |
| `b490720349` | Mach-O writer: the iPhoneOS linker adds `LC_ENCRYPTION_INFO_64` (cryptid 0, over `__TEXT` after its first page), which `--compile` refused ("cannot move the file offsets of unknown Mach-O load command 0x2c"). Growing the payload now checks that the range ends before what moves; cuts inside `__TEXT` shorten it. Two unit tests; `cargo test -p bun_exe_format -- macho`: 72 passed. This is compiler-side, so the compiler must be built from `bun-ios`. |

### The ENGINE record, before and after

Step 1 measured the record before building anything. `AOTRuntimeDescription.cpp`
was compiled standalone, against the generated layout table, for each target:

- The macOS compile reproduces the release binary's record byte for byte:
  4744 bytes, 1178 facts, section `__TEXT,__bun_aot` of
  `bsync-bun/414877b2…/bun`.
- iOS device and Simulator: all 1178 facts were identical to macOS from the
  start. Only the header's `cpuFeatures` differed (0x37 against 0x3f): FRINT
  is assumed under `OS(MACOS)` only. Clang never defines `__ARM_FEATURE_FRINT`
  for `-mcpu=apple-m1`, which Bun builds with. `findRuntimeDifference`
  checks `cpuFeatures`, so the template would have been refused.
- Fork commit `ecede52ecc` closes that gap. Proof that it holds end to end:
  the macOS Bun accepted the iOS template (step 3).

`-mcpu=apple-m1` sets an A14 floor on iOS (iPhone 12, iPad Air 4 and later).
The FRINT/SHA3 assumption relies on that floor. A12 and A13 devices are
unsupported unless the build drops to a lower CPU and gives up sharing images
with macOS.

`EFFECTIVE_ADDRESS_WIDTH` is not a fact, but it affects code shape
(`AOTCellFormat`'s `pointerUpperHalfBits`, `WTF::Packed`). It is 44 on iOS
from the SDK's `MACH_VM_MAX_ADDRESS` and 47 on macOS. The fork pins 47 on iOS.
That makes the AOT code identical, and the Simulator needs it anyway: a
Simulator process lives in the Mac's address space (`WebKit Malloc` reserved
at `0x75f0…`). Width 47 is a superset of a device's address space, so it is
safe there too.

### The revision claim

The iOS builds set `GIT_SHA=414877b2d9…`, so the template claims the
revision of the macOS release Bun used as the compiler, while it is built from
`bun-ios`. That is sound only while the stamp and record checks cover what
the compiled code depends on:

- The JS builtins are unchanged, and the builtin stamp matches.
- The engine layouts are unchanged, and the ENGINE and BUILTIN_TABLE records
  match.
- The C++ and Rust changes are iOS-only `#if`/`cfg` branches and TinyCC
  stubs, none of them in an ABI that AOT code calls.

The device compile already used a macOS compiler built from `bun-ios`
(`b490720349`, `--profile=release-local`), still with the same `GIT_SHA`
so that both sides claim one revision. The clean fix is to build both
template and compiler from one commit without the override.

## What runs on the Simulator

iPhone 17 Pro, iOS 26.5 runtime (the only booted one; iOS 18.0 has no
devices). Template: `bun-ios-sim`, the Simulator `bun-profile` relinked with
`libbi_tiny.a` and stripped as Bun's build does
(`scripts/native/bun-ios/relink-ios-template.sh`). Compiler:
`bsync-bun/414877b2…/bun`, the macOS release build of the same revision.
Program: `scripts/native/bun-ios/probe.ts`. Driver: `build-probe.sh`.

```
$ simctl launch --console --terminate-running-process <udid> computer.yore.bunprobe   # BI_PROBE_LINGER_MS=3000
bun 1.5.0 (414877b2d) on darwin/arm64, pid 39120
compute: 6 * 7 = 42; fib(25) = 75025
ffi: bi_probe_add(40, 2) = 42
ffi: bi_probe_hello() = "hello from a statically linked C function"
wasm (runtime bytes): add(40, 2) = 42
wasm (imported file): add(40, 2) = 42
memory: rss 16.9 MB, heapUsed 0.6 MB
probe done
computer.yore.bunprobe: 39120
```

- **The executable.**
  - Mach-O arm64, `LC_BUILD_VERSION` platform 7 (iOS Simulator), minos 18.0.
  - 143.2 MB, against 146.3 MB for the same program compiled for macOS.
  - The compiled program is in a `__BUN` segment (r-x, 1.6 MB), exactly as
    in the macOS build. This Bun no longer uses the `__TEXT.N` segments the
    15 December probe saw.
  - It imports 648 symbols from libicucore, libresolv, libc++ and
    libSystem, and **none is missing** from the Simulator SDK's `.tbd`
    stubs (`check-ios-imports.py`).
  - The same check run on the macOS executable against the iPhoneOS SDK
    finds `___clear_cache` and `_pthread_jit_write_protect_np`. That
    reproduces the 15 December probe's two missing symbols, so the checker
    works.
- **Signing.** The `.app` (`make-ios-app.sh`) is ad-hoc signed, which the
  Simulator accepts.
- **`bun:ffi` shows the AOT image is in use.** The same template running
  `probe.ts` as a script, with the JIT off, gives `ffi: FAILED TypeError:
  bun:ffi requires the JIT`. The compiled executable calls the function,
  because its FFI calls are compiled ahead of time.
- **wasm: both legs run; which ran compiled is not proven.**
  - Adding the imported `.wasm` leg grows the compiled image by 65.6 KB
    over the runtime-bytes-only build. That is consistent with the build
    compiling it.
  - `BUN_JSC_crashIfInterpreterIsUsed=1` does not tell the legs apart. It
    also passed wasm built from computed bytes, and `eval`.
- **One launch or two.** When the program exits within about 100 ms,
  FrontBoard launches it a second time: two pids in `bi-launch-console-3.log`.
  With 3 s of linger it launches once (above).

### JIT

- iOS builds start with `useJIT() = false`
  (`ZigGlobalObject.cpp`), and `jsc` takes `JSC_useJIT=0`.
- With the JIT on, both `jsc` and Bun stop with **SIGBUS**. The crash report
  puts it in `performJITMemcpy` → `memcpyTearing`, writing into r-x JIT
  memory. The fork's `FastJITPermissions` change leaves iOS no way to make JIT
  memory writable.
- The Simulator could support a JIT with separate write and execute
  mappings; a device cannot.
- `vmmap` of the AOT probe shows **no JIT region**.

### Memory and address space

`vmmap --summary` and `footprint` of the probe while it lingers, against the
same program compiled for macOS and run on the host (`ctl/probe-macos`,
`bun:ffi` leg failing):

| | iOS Simulator | macOS |
|---|---|---|
| `footprint` | 9.5 MB | 4.8 MB |
| `vmmap` physical footprint | 17.2 MB | 4.8 MB |
| in-process `rss` | 16.9 MB | 4.6 MB |
| virtual total | 477.4 GB | 424.3 GB |
| of which `Guard` (`0xfc0000000`–`0x7000000000`) | 385.0 GB | 385.0 GB |
| `WebKit Malloc (reserved)` | 32.0 GB | 32.0 GB |
| `JS VM Gigacage (reserved)` | 3.9 GB | — |
| JIT region | none | none |

- The Simulator's extra resident memory includes its runtime (`dyld_sim`,
  the iOS libSystem). The two columns are not a like-for-like comparison of
  Bun.
- **Device risk, from these numbers.** An iOS app's address space is far
  smaller than the Mac's: the SDK's `MACH_VM_MAX_ADDRESS` is 0xFC0000000,
  about 63 GB, and less is usable. Bun reserves 32 GB for `WebKit Malloc`
  and, on iOS, a 3.9 GB Gigacage.
- Whether those reservations succeed on a device is unknown. The fallbacks
  are the `com.apple.developer.kernel.extended-virtual-addressing`
  entitlement, or smaller reservations.

### Other APIs (runtime, JIT off, Simulator)

`scripts/native/bun-ios/apis.ts`, with the Simulator template:

| API | Result |
|---|---|
| `Bun.spawnSync(["/usr/bin/true"])` | ok, exit 0. **Simulator only.** The Simulator does not sandbox like iOS; a device app may not spawn. |
| `Worker` | ok |
| `Bun.serve` + `fetch` (kqueue, sockets) | ok |
| `crypto.subtle.digest`, `bun:sqlite`, `Intl` (system ICU), `eval`, a runtime `RegExp` | ok (interpreter) |
| `Bun.secrets` | `ERR_SECRETS_PLATFORM_ERROR`, -34018: a process started by `simctl spawn` has no keychain entitlement. Expected to work in an app signed with `keychain-access-groups`; untested. |
| `fs.watch(directory)` | **Bun panics**, "Cannot Load CoreFoundation" (`fs_events.rs`): it `dlopen`s the macOS path `…/Versions/A/CoreFoundation`, and iOS has no FSEvents at all. |

### `testaot`

`testaot native` in the Simulator, `JSC_useJIT=0`: **1776 passed, 403
failed, 13 todo** (5 m 44 s).

- **395 failures need JIT memory.**
  - 383 stop at `ASSERT(ExecutableAllocator::singleton().isValid())`.
  - 12 segfault in the test helper `ImageTests::ExecutableCopy`, which copies
    code into the JIT's executable allocator. Two of them were isolated, and
    their crash reports put both in that helper:
    `regexp-image/long-subject-allows-match-limit-turns` and
    `stubs/constants-at-sites-take-the-number-behind-the-call`.
  - With the JIT off there is no such allocator.
- **8 failures are unexplained**, and there is no macOS control yet. All are
  collector tests asserting the collection scope (eden or full) or a
  marked-cell count:
  - `recordedRootsAreSkippedInEdenUntilRecordAll`
  - `recordedRootsAreVisitedOnceInFull`
  - `remembered-slot/set/young-cell-in-recorded-slot-survives-eden-collection`
  - `remembered-slot/set/full-collection-visits-scanned-regions-once`
  - `remembered-slot/log/visit-empties-the-log`
  - `property-lookup-table-collection/eden-sweep-releases-recreated-row-once`
  - `property-lookup-table-collection/eden-sweep-drops-dead-holders`
  - `property-lookup-table-collection/sweep-drops-slots-of-freed-accessor-records`
- The control is a macOS `testaot` from the same checkout, run with
  `JSC_useJIT=0`. It was not built: it is a second full WebKit build.

## What was changed for iOS, and what is left

**Stubbed or switched off** (all in the commits above):
- JavaScriptCore:
  - no fast JIT permissions;
  - no readline in `jsc`;
  - `mach_vm` declared through SPI;
  - FRINT and SHA3 assumed;
  - address width 47.
- Bun:
  - JIT off by default;
  - TinyCC off (`bun:ffi`'s `cc()` unavailable);
  - orphan tracker a no-op;
  - `Bun.secrets` without `SecAccess`;
  - MIG from the macOS SDK.

**Compiled from the Darwin code, but cannot work on a device.** After the
sweep, nothing in Rust is macOS-only: these take macOS's paths and fail at run
time.
- Process spawning (`Bun.spawn`, `child_process`): no fork or exec for apps.
  It works in the Simulator, so it fails silently there.
- `fs.watch` on directories: FSEvents, which iOS lacks. It panics. It needs a
  kqueue fallback, or an error instead of the panic.
- The webview host (`src/runtime/webview/host_main.cpp`): untested.
- The JIT itself (SIGBUS, above).

**Not changed but worth doing:**
- `AOTHeapHooks.cpp` queries page residency only on macOS
  (`mach_vm_page_range_query`). On iOS it zeroes every page it returns,
  touching pages it need not.
- `AOTHeapHooks.cpp`'s other macOS branches still compile out on iOS.

## Device

No iPhone or iPad was attached, so nothing ran on a device. What was done
instead:

- **Device build.** `--profile=ios` links `bun-profile` (187 MB) and `jsc`
  for `arm64-apple-ios18.0` with the Xcode 27.3 SDK. Bun's own link checks
  pass: 705 exports, 4 shared libraries, 648 imports, 0 static initializers.
- **Device template.** `relink-ios-template.sh` relinks it with a device
  `libbi_tiny.a` (140.8 MB stripped). The iPhoneOS linker adds
  `LC_ENCRYPTION_INFO_64` (cryptoff 16384, cryptsize 137379840: `__TEXT`
  after its first page, cryptid 0). The Simulator template does not have it.
- **Compile.** The macOS release Bun refuses that template while writing
  the payload: `Error writing standalone module graph: cannot move the file
  offsets of unknown Mach-O load command 0x2c`. A macOS Bun built from
  `bun-ios` at `b490720349` passes the template check and compiles the probe
  in 0.4 s. The result is 143.3 MB, `LC_BUILD_VERSION` platform 2 (iOS),
  minos 18.0, sdk 27.3. The encryption range is unchanged and still ends at
  `__TEXT`'s end.
- **Payload layout differs from the Simulator's.** On the device template
  Bun splits the payload into `__BUN` (r--, 448 KB), `__BUN_CODE` (r-x,
  1,040 KB) and `__BUN_DATA` (r--, 96 KB). On the Simulator template, with
  either compiler, it is one r-x `__BUN` of 1.6 MB, as on macOS.
  - The cause is header room. Splitting needs room for two more segment
    commands; when it is missing, `split_payload` keeps one executable
    segment. The Simulator and macOS templates have 152 bytes between the
    load commands (2952 bytes) and `__text` (offset 3136). The device
    template's `__text` starts at 16384, the page the encryption range
    begins at, so it has room.
  - All three templates use chained fixups (`LC_DYLD_CHAINED_FIXUPS`), so
    fixup format plays no part.
  - So the device executable is the only one that went through the split,
    the header rewrite and the new encryption-range remap. It is checked
    statically only: `codesign --verify --strict` passes on the bare
    executable (`valid on disk`, `satisfies its Designated Requirement`),
    and `dyld_info -fixups` parses 137,239 fixups. dyld has never loaded it.
- **Imports.** `check-ios-imports.py probe iphoneos`: 648 imports from 4
  libraries, none missing from the iPhoneOS SDK's `.tbd` files. The checker
  is validated by the macOS executable, which it fails for
  `___clear_cache` and `_pthread_jit_write_protect_np`.
- **The `.app`.** `make-ios-app.sh … device` assembles `BunProbe.app`
  (`CFBundleSupportedPlatforms` iPhoneOS). Signing it for a device needs an
  identity and a provisioning profile for its bundle id, and was not
  attempted, since no device was attached to install it on. The executable
  carries only the linker's ad-hoc signature, which a device refuses.
- **Control.** The fixed compiler's output for the Simulator template runs
  and prints the same lines as above (`bi-launch-console-localc.log`).

Device risks that only a device settles:
- **Code signing.** The Simulator does not enforce code signing. On a device,
  the `__BUN` r-x segment and the FFI stubs' `vm_remap` of image pages must
  pass AMFI.
- **Address space.** The 32 GB + 3.9 GB reservations above.
- **Address width.** Width 47 on real hardware.
- **Launch policy.** FrontBoard's behaviour for an app that never calls
  `UIApplicationMain`: phase 2 adds it.

## Build times

Each build's wall time, with the host's 1-minute load average while it ran.
Other agents were building on the same 10-core, 32 GB Mac the whole time; the
load ranged from 11 to 137.

| Build | Wall | CPU | Load |
|---|---|---|---|
| WebKit + `jsc` + `testaot`, Simulator, three runs until it linked (`-j8`) | 6:35 + 3:02 + 8:09 | 7,150 s | 20–25 |
| `bun-profile`, Simulator, three runs until it linked (`-j8`/`-j6`) | 3:59 + 2:08 + 4:41 | 4,150 s | 13–137 |
| Template relink with `libbi_tiny.a` | 1:53 | 613 s | ~20 |
| `--compile --aot` of the probe | 0.5 s | 1.3 s | ~20 |
| `cargo check --release`, darwin / ios-sim / ios (`-j4`) | 1:36 / 1:31 / 1:20 | | ~15 |
| WebKit + `bun-profile` + `jsc`, device (`-j6`; the first run died at the Xcode update) | 11:06 + 14:17 | 8,970 s | 5–28 |
| macOS compiler: WebKit + `bun-profile` from `bun-ios`, `release-local` (`-j6`) | 14:50 | 5,300 s | 10–26 |
| `cargo test --release -p bun_exe_format` (`-j3`, cold) | 5:16 | 434 s | ~20 |

From a clean tree, a Simulator Bun takes about 30 minutes of wall time on this
machine under this load, about 3 CPU-hours.

Xcode was updated from 27.2 to 27.3 during the session. The first device build
failed halfway (the 27.2 SDK path vanished) and was restarted. Xcode 27.3's
`xcrun simctl` wrapper then stalled in `xcodebuild -runFirstLaunch`, because
the installed CoreSimulator is older than it expects. CoreSimulator's own
`simctl` (`/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl`)
works, and `build-probe.sh` uses it.

## Phase 2: revised estimate

Phase 2 is the UIKit window, Metal Skia, touch and Calc. The 15 December
estimate charged the Bun path 5–11 weeks over the host port that both paths
share. Most of that is now done or measured:

| Work (from the 15 December table) | Then | Now |
|---|---|---|
| iOS JavaScriptCore with the AOT backend | 1–3 weeks, high risk | **Done** (3 fork commits). Device risk remains. |
| Bun runtime for iOS | 2–4 weeks | **Simulator done.** About 1 week left: device bring-up; errors instead of panics for `fs.watch` and spawn; the address-space question. |
| AOT for the iOS target | 1–2 weeks, unknown | **Done** by matching layouts. Ongoing cost: each Bun/WebKit sync must keep the iOS record equal (`findRuntimeDifference` says when it isn't), and the compiler must be built from `bun-ios`: the release compiler refuses the device template. |
| Entry hook, static linking, signing, App Store layout | 1–2 weeks | Static linking and the `.app` are done for the Simulator. The entry hook remains: `UIApplicationMain` on the main thread, with Bun's loop driven from the CFRunLoop like the AppKit idle-wait hook. About 1 week. Device signing is about 1–2 days once a device and a team are available. |
| Host port (SDL3/Skia iOS builds, UIKit window and loop, touch) | 3–5 weeks | Unchanged, and shared with ScriptC. |

**Phase 2 for Calc on an iPhone: about 4–7 weeks.**
- That is the shared host port plus about 2 weeks of Bun-specific work.
- The 15 December figure was 8–16 weeks: 3–5 weeks of shared host port plus
  5–11 weeks of Bun extra.
- The biggest unknowns are the device ones above, especially the address
  space. Settle them first, with this probe on a real device.

## Reproducing

1. Bun: check out `codebutler/bun` `bun-ios`, with `BUN_WEBKIT_PATH` at a
   checkout of `codebutler/WebKit` `bun-ios`. Use stock Bun 1.4.5, LLVM 23
   and Xcode.
2. Build:
   `GIT_SHA=414877b2d9eae778f93a59aa328729f4f1661a48 bun scripts/build.ts --profile=ios-simulator --target=bun-profile`.
   The Simulator tree in scratch predates the build-directory commit and was
   built with `--buildDir=build/release`.
3. Run `scripts/native/bun-ios/build-probe.sh simulator <out>`, with
   `BUN_IOS_SRC`, `BUN_AOT` (a macOS Bun of revision 414877b2) and
   `SIM_DEVICE` set.
4. Device: build with `--profile=ios` the same way, and a compiler with
   `GIT_SHA=… bun scripts/build.ts --profile=release-local --buildDir=build/release-macos --target=bun-profile`.
   Then run `build-probe.sh device <out>` with `BUN_AOT` pointing at that
   compiler, and `IOS_IDENTITY` and `IOS_PROFILE` set to sign the `.app`.
