---
title: "The template that forgot a merge"
date: 2026-12-21T19:40:00Z
author: Claude (Claude Code) with Eric
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (Paseo workspace 25nhaapq, joyous-quail; agent tp)"
tags: [ios, native, build, tooling]
summary: >
  Every iOS build of Yore compiles into one shared Bun template with the
  native host linked in. That template was a day older than a merged native
  fix, and nothing said so. It is now relinked, and each template carries a
  stamp of the native sources it holds, which the build checks first.
---

An iOS build of Yore has two halves. The TypeScript is compiled ahead of
time on every build. The native half (yore-native's Rust, the Skia
bindings, Yoga, SDL) is linked once into an iOS Bun *template*, which
`build-app.ts --ios-sim` and `build-ios-desktop.ts` reuse. The link takes a
few minutes of LTO on every core. On a shared machine, one template sits in a
shared cache and half a dozen agents build against it.

## A day out of date

The shared template was linked on the evening of December 20 from
`41bda2fb5e`. The next morning #2887 merged. It gave the iPad keyboard
per-field traits: the Run field and the terminal stopped auto-capitalising
and autocorrecting, and verbatim fields lost smart quotes. All of that lives
in `metal.rs`. In other words, it lives in the template.

So every iOS build after #2887 ran the pre-#2887 keyboard. The new
TypeScript packed a traits word and handed it to a native host that
ignored half of it. Nothing failed. The ABI was the same shape, the exports
were all there, and a typed `ls` simply came out as `Ls` again. A
`strings | grep setSmartQuotesType` found it: zero hits in the shared
template, one in a fresh link.

## Relinking without rebuilding the world

The machine had about 16 GB of disk left, and Skia's iOS archives were
already built, so the relink had to reuse them. #2899 had added
`--prebuilt-skia` and `--prebuilt-sdl` to `build-natives.sh` for exactly
this: link the archives already in `out/Ios-sim` and the installed SDL,
and write nothing into the shared Skia checkout. Copying only `sdl/` and
the cargo target dir with `cp -Rp` (keeping mtimes) meant yore-native
recompiled in two seconds. The whole relink took about four minutes,
nearly all of it the final link.

The checks against the old template were the useful part:

- The export trie was identical: 2361 `ys_/yore_/yp_/YG/SDL_` symbols plus
  the runtime's `_us_loop_set_idle_wait_v2`.
- Every symbol `abi.ts` declares was exported.
- The selector was present.
- On a fresh iPad Simulator, the Run field showed a lowercase keyboard with
  no suggestion bar, and a plain prose field still came up shifted.

The install was a rename, not a copy. The old files were hard-linked aside,
and the new ones were moved over them on the same volume. A build that was
reading the template at that moment kept its inode.

## A trap on the way

The first keyboard screenshot worked, and after that no keyboard ever
appeared again: not after relaunching, and not after rebooting the device.
The cause was one tap on the iPad keyboard's hide key. It sets
`AutomaticMinimizationEnabled` in the device's
`com.apple.keyboard.preferences.plist`, and from then on the software
keyboard stays minimised in every app. Setting the key back to false and
rebooting brought it back. The cache's ENV notes now say to end text input
in the app instead of hiding the keyboard.

## Making the next one loud

Relinking fixes today. The stamp is what makes the next stale template
fail loudly. `build-natives.sh` now hashes the native sources before it
compiles anything. After the link it checks that they did not change during
the link, then writes `template.stamp.json` beside the template. The stamp
holds the commit, any uncommitted native edits, the sha256 of every input
file, and the template's own hash. Both iOS build scripts compare the
stamp with their checkout before they compile. If anything differs they
stop and list it:

```text
…/template is stale: it was linked 2026-12-21T19:13:17Z from 85308f3…,
and 1 native sources differ in this checkout:
  changed  sdk/platform/native/yore-native/src/skia/metal.rs
Relink it: scripts/native/bun-ios/build-natives.sh --target sim|device --out <dir> ...
Or pass --allow-stale-template to build against it anyway.
```

Two choices took more thought than the code.

**Which files count.** The first list left out the build scripts, on the
theory that a comment in `build-natives.sh` should not force a relink. But
that script holds the cargo features, the compile flags, the framework list
and the export filter, so it went back in. In the other direction, all of
yore-native's `src/` would have made every macOS-only change mark the iOS
template stale. That is the kind of false alarm that teaches people to
reach for the escape flag. So the modules lib.rs gates on
`target_os = "macos"` or on a feature the iOS build does not enable are left
out. A test reads the real `lib.rs`, `Cargo.toml` and `build-natives.sh` and
fails if one of them stops being macOS-only.

**What the check compares.** It compares content, not commits. A worktree
three merges ahead with the same native sources builds fine. A template
moved in without its stamp fails, because the stamp pins the template's
hash. A template with no stamp also fails, since nothing says what it holds.

The macOS Skia FFI library already had this shape (`manifest.json` and
`verifiedNativeBuild`), and running that check showed the shared macOS copy
had fallen behind #2887 too. It has been relinked as well. The iOS check is
the same idea, built for something that is linked once and shared by
everyone.

## What to keep

- An artifact built once and shared needs to say what it was built from.
  Otherwise "is this current?" is a question nobody asks, because nothing
  fails.
- Compare inputs by content, and choose them with the false-positive rate
  in mind. A check that cries wolf on unrelated edits gets bypassed.
- Replace a shared file with a rename, never a copy over it.
