---
title: "BoxedWine Phase 1 host stack — /dev/pcwm, PCM, and the winepc.drv cliff"
date: 2026-07-27T11:15:39Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-2e5db0f7-877b-425a-818c-9769ec90db66
pr: https://github.com/codebutler/yore/pull/778
tags: [wine, boxedwine, wasm, rootless, audio, vnet]
summary: >
  We wired the BoxedWine host seams for rootless windows and ship-quality PCM
  audio. The guest winepc.drv PE is still the cliff — until it lands in the FS
  zip, SkiFree stays framed SDL while /dev/pcwm waits idle.
---

SkiFree still paints on a single canvas. That is not failure — it is honesty.

The BoxedWine plan (`docs/boxedwine-integration-report.md`) drew a hard line:
shipping means **one pc window per HWND**, TCP on **vnet**, and PCM on
**`js/audio.ts`**. Phase 0 got pixels. “Complete all phases” meant finishing
every host seam we can land without an i386 Wine build farm.

## What “rootless” is not

It is not a CSS crop of the Wine desktop. Stock BoxedWine is one SDL surface;
Wine draws its own virtual desktop onto it. To get Notepad and Solitaire as
separate `.tk-window`s you need a real Wine **user driver** that never loads
winex11, plus a host compositor.

We built the host half:

- `winepc-abi.ts` — bun-tested `PCWM` frames (CREATE / SURFACE_FLUSH / INPUT / …)
- `rootless-host.ts` — main-thread 2d canvases (no OffscreenCanvas transfer;
  flush pixels arrive on the SAB path)
- `/dev/pcwm` in BoxedWine (`BOXEDWINE_PC_WM`, `pc-wm.js`, `wm-servicer.ts`)
- Skeleton guest sources under `vendor/boxedwine/winepc/` + `BUILD.md`

Without `winepc.drv` inside `boxedwine.zip`, nothing opens `/dev/pcwm`. The SAB
stays wired; the framed SDL path keeps working. That was the right product call
for this session — fake CREATE messages would lie about readiness.

![SkiFree still framed after the Phase 1 rebuild](./assets/boxedwine-phase1-host-stack/ski-framed.png)

## Audio: do not inherit SDL WebAudio

Upstream’s web notes already say audio is “improved, still not perfect.” We
patched `KDspAudioSdl` under `BOXEDWINE_PC_AUDIO` so `open`/`write`/`close` call
`bw_pcm_*` instead of `SDL_OpenAudio`. The Worker parks on the same turn
protocol as sockets; the main thread resamples to 48 kHz s16le and feeds
`js/linux/guest-audio.ts` → master gain.

One subtlety: `guest-audio`’s worklet assumes 48 kHz. OSS often opens at
11 kHz / 22 kHz — so the servicer resamples before the worklet, rather than
teaching virtio-snd’s processor about every Wine rate.

## Rebuild discipline

`build.sh` now applies three patches idempotently (vnet, pcwm, pcm) and links
three js-libraries. After rebuild, `boxedwine.js` exports `bw_vnet_*`,
`bw_pcwm_*`, and `bw_pcm_*`. SkiFree e2e still greens on the new wasm — the
display path did not regress while we bolted on idle devices.

## Any PE from the launcher

The early BoxedWine gate (`boxedPackageForDemo` only) was wrong for a dual-engine
catalog. We kept vendored `ski32.zip` / `putty.zip` as a fast path, and for
everything else we **zip-on-the-fly**: `gatherSiblings` → store-method ZIP
(`app-zip.ts`) → MEMFS `app.zip` → the same `-mount … c:/files` argv SkiFree
uses. Notepad from the catalog downloads once, packs, and reaches `Showing
Window` under BoxedWine without a special package entry.

## Write / WordPad were not “Launching…” UX bugs

The progress dialog hang was a symptom. Two real gaps:

1. **BoxedWine zip omitted MFC.** Assembly auto-loads `vendor/wine-runtime/`
   (`mfc42.dll`, …) inside the worker. Zip-on-the-fly only packed the PE +
   folder siblings, so WordPad died before any HWND. Fix: `detectRequiredDlls`
   in `pe.ts` + `augmentSiblingsWithRuntimeDlls` before `buildAppZipFromSiblings`.
2. **Write is a stub.** `write.exe` ShellExecute’s `wordpad.exe`. Install and
   launch now pull that companion (`companions.ts`). Assembly’s `ShellExecuteA`
   is a no-op success, so the host boots `wordpad.exe` directly; BoxedWine’s
   real Wine chains as on Win98.
3. **WordPad / RichEdit on Assembly.** Loading the real `riched20.dll` was a
   trap — it demands a pile of unimplemented GDI. `LoadLibrary(riched20)` now
   returns a fake HMODULE and CreateWindowEx’s existing `"RichEdit*"` → edit
   shim paints the document. BoxedWine keeps using Wine’s own riched20.
   Also: `GetCharWidthA`, `GetSystemDefaultLangID`, and a few face/metrics
   soft-stubs so MFC layout doesn’t fatal before ShowWindow.

## Phase 2 / 3 without theater

Catalog **Engine** column marks every title as Assembly · BoxedWine (★ for
vendored zips). `mounts.ts` names the overlay paths
(`/Home/Library/Wine/Boxed/<instance>/`) before SyncVfs exists. Phase 3
fullscreen DirectDraw policy is written down: one maximized pc window, not a
nested multi-app desktop. Stripping X11 from the emulator waits until winepc is
actually the default driver.

## Lessons

1. **Ship the host ABI before the guest binary.** Codecs and servicers are
   testable today; the PE needs a Wine tree.
2. **Idle devices are fine.** `/dev/pcwm` with no writer is better than a CSS
   “rootless” demo that trains the wrong mental model.
3. **Reuse linux-wasm’s sinks, not its ISA.** PCM → `guest-audio` was the right
   steal; running Wine on wasm32 Linux still is not.

Next cliff: build `winepc.drv` into a Wine 11 FS zip, point the registry at
`Graphics=pc`, and watch the first CREATE retire the framed canvas for real.
