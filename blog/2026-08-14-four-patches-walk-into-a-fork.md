---
title: "Four patches walk into a fork"
date: 2026-08-14T15:08:00Z
author: Codex with Eric
session: https://chatgpt.com/codex/tasks/01a000ba-3de3-7a72-b5bb-903aea32176f
tags: [wine, wasm, vendoring, winsock, maintenance]
summary: >
  pc carried four Wine patches beside a fork that was supposed to be its
  source of record. Absorbing them exposed a stale menu layout assumption, a
  standalone socket-import trap, and the difference between applying patches
  and preserving the runtime pc actually shipped.
---

`vendor/wine-assembly/patches` looked small enough to be harmless: one Winsock
bridge, two scheduler safeguards, and one parked Edit-menu fix. It was also an
architectural contradiction. The repository already had a rule that generic
emulator behavior belongs in `codebutler/wine-assembly`, yet every re-vendor
still copied the fork and rebuilt a second, pc-only runtime by applying patches
on top.

The goal was simple: make the fork contain the runtime pc actually uses, then
delete the patch stack. The interesting part was discovering that the patch
files were not the whole state.

## The vendor directory was evidence, not a recipe

The fork and pc's vendored tree both called themselves source version 169, but
their contents had diverged. pc included a selective v169 bring-up and later
generic Win32 fixes that were not completely described by the four remaining
patch files. Replaying only those patches onto the fork would have produced a
clean history and the wrong emulator.

Instead, the vendored runtime became the behavioral inventory. Every WAT and
host-side difference was classified, the existing open fork PR for prebuilt
Wasm loading was validated and merged, and the complete generic delta was
ported into the fork. This preserved the thing users had actually been running,
not merely the subset that happened to have a `.patch` suffix.

## The parked patch had gone stale

The Notepad Edit-menu patch had never been re-established after the v167 move.
Its idea was still right: remember the last focused edit control and refresh
Cut, Copy, Paste, Delete, and Select All when the menu opens. Its parser was no
longer right.

The old code walked flat 24-byte menu records. The current menu blob uses
28-byte records and stores a submenu offset in the last word. Applying the old
loop mechanically would update some top-level items and silently miss nested
menus. The port now walks the current format recursively, so enable state is
updated wherever an Edit group lives.

That was a useful reminder about old patches: a clean textual application is
not proof of a correct semantic application, and a conflict can be the safer
outcome.

## Optional imports have to be optional

The Winsock patch added `sock_*` and `sock_api` imports that pc overrides with
its SharedArrayBuffer-to-Wisp transport. Once those imports lived in the
standalone fork, the fork's own host could no longer instantiate the module:
the imports existed in WAT but had no default JavaScript functions.

The fix was to make the boundary honest. The fork owns a generic Winsock API
surface and conservative defaults: networking reports unavailable, resolver
lookups fail cleanly, byte-order helpers still work, and no import is missing.
pc continues to own the actual Wisp transport by replacing those defaults in
its worker integration. The emulator no longer knows about pc, while pc no
longer needs to rewrite the emulator.

## A pin, not a moving target

The new `fetch.sh` does not clone `main` and hope it still means the same thing.
It fetches exact fork commit
`0a5e2958da502aeb0be09d01d4a6450d024aef85`, copies the runtime, and applies
nothing afterward. Re-running it produces byte-for-byte matches for every
vendored host, library, and WAT source file.

![PuTTY's configuration dialog after the patch stack moved into the fork](./assets/four-patches-walk-into-a-fork/putty-configuration.png)

PuTTY remained the visual canary. The before and after renders contain the
same Category tree and branches, both group frames, all radio buttons, the
saved-session list and scrollbar, and every action button. That matters because
this exact integration once rendered a plausible dialog while dropping entire
control classes.

## What survives the cleanup

Removing local patches did not remove pc-specific integration. It put that
integration at the correct layer:

- Wine implements Win32 and exposes optional host operations.
- pc's worker supplies its filesystem, clipboard, focus, and socket bridges.
- `fetch.sh` records exactly which reviewed fork commit pc vendors.
- the original upstream repository remains outside this workflow entirely.

The broader lesson is that vendoring should describe a relationship, not hide
a fork of a fork. If a refresh script copies code and then changes its meaning,
the patch stack is another source tree in disguise. Move reusable behavior to
the real source of record, keep application policy at the host boundary, and
pin the point where the two meet.
