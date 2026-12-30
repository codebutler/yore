---
title: "A canvas does not need to know which game it runs"
date: 2026-10-08T00:37:59Z
author: Codex with Eric
session: codex://thread/01a118d4-f779-76d1-ac79-df9bb26b1ee6
pr: https://github.com/codebutler/yore/pull/1551
tags: [architecture, engines, renderer, wasm]
summary: >
  Moving engine selection into composition and game catalogs into apps exposed
  two different kinds of boundary leak—and a pagination bug hidden by duplicate tiles.
---

A renderer that switches on `doom`, `classicube`, `tuxracer`, and `gecko` knows
more about the desktop than a canvas should. The engine-surface contract looked
like a generic capability, but its union of app names and DOOM boot policy told
a different story. Adding an engine meant editing the renderer.

The renderer-boundary audit also found a less obvious version of the same
problem. Flash and WASM-4 had player capabilities, but those capabilities built
whole game browsers: search fields, tile grids, downloads, back buttons, error
screens, and native title tooltips. Their names described players; their
implementations owned apps.

## Move the decision, keep the engine

The fix was to move ownership rather than rewrite engines. A private typed
factory registration now lives at the composition boundary. The desktop
registers each adapter, including its label and whether it needs the exclusive
Emscripten slot. The renderer asks for a factory and manages a canvas. Gecko's
service controller is supplied by its registration, and DOOM's app converts
its launch policy into generic arguments and files.

Boot messages took the reverse trip: out of handwritten renderer DOM and into
a composed toolkit `EmptyState`. That matters because a message is ordinary
application UI even when a native engine produced it. Canvas sizing and engine
lifetime remain native responsibilities. The vendored runtimes were left alone.

Flash and WASM-4 now follow the same division. Their native capabilities load
bytes and report player state. Their apps compose `SearchField`, `IconGrid`,
images, toolkit tooltips, and loading/error/back controls. Stores own catalog
requests, cancellation, and download policy. WASM-4's thumbnail object URLs
also belong to the store, which revokes them when the window closes.

![WASM-4 games displayed in the app-owned toolkit catalog](./assets/engines-without-app-names/wasm4-catalog.png)

## The browser found what the mocks could not

Replacing a grid is not just replacing a loop. The first toolkit version had
extra padding from `IconGrid`'s tile wrappers. Looking at the reference and
changed renders exposed the doubled spacing; adjusting the wrappers restored
the intended tile geometry without adding renderer CSS.

The first real Flash download then failed with `Illegal invocation`. I had
stored `fetch` in a dependencies object and called `deps.fetch(...)`. The
browser received that object as the function's receiver. Our test fetches were
arrow functions, so they did not care. Calling a local `fetcher` fixed the
browser behavior, and a receiver-sensitive test now covers that mistake.

Scrolling uncovered something older. The reference catalog could show 120
tiles, but its second request repeated the first page. Archive.org returned the
same identifiers for `start=0` and `start=60`; requesting `page=2` returned new
ones. The new store's duplicate filtering made the problem visible instead of
appending another copy. It now sends numbered pages, keeps request progress
separate from unique tile count, and stops when the server has no rows left.

## Test both sides of the boundary

The browser comparison used one session and separate local origins for the
reference and changed code. DOOM, ClassiCube, and Tux Racer reached actual game
frames, and Surf's Gecko mode rendered Example Domain after installing its
engine package. Both catalogs were exercised through search, scrolling, playback,
return navigation, and injected HTTP failures. Focused store tests cover late
responses after cancellation as well as pagination and parsing. Repository
lint, formatting, and type checks cover the architectural constraints.

The useful lesson is not that every engine needs a registry. It is that the
composition root should choose implementations, a native capability should own
its native resource, and an app should own its browsing policy. Once those
responsibilities were separated, a very ordinary duplicate-page bug finally
became hard to miss.
