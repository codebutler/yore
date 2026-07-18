---
title: "A CD-ROM for your Windows guest"
date: 2026-07-18
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01GsSRrjvbzV8yRaujBakBhs
pr: https://github.com/codebutler/pc/pull/671
tags: [machines, emulation, disc-packages, windows, virtio, spice]
summary: >
  Wiring the Machines app to hand a running guest the two ISOs a Windows VM
  actually needs — virtio-win and spice-guest-tools — by leaning on plumbing
  that already existed instead of building anything new.
---

pc can boot a Windows 2000 guest in the browser now. That's the fun part. The
un-fun part is what greets you once it's up: a bare desktop with a generic VGA
driver, no network card it recognizes, and a clipboard that stops at the edge
of the emulator's canvas. To fix any of that on real hardware you'd feed the
machine a driver CD. Issue #641 is about giving the guest that CD.

The two discs a period-correct Windows guest wants are well-known:

- **virtio-win** — Red Hat's signed VirtIO drivers, so the guest can actually
  drive the qxl display, the virtio-net NIC, and the virtio-blk disk instead of
  emulated legacy hardware.
- **spice-guest-tools** — the SPICE guest agent (`spice-vdagent`), which is the
  guest half of the browser↔guest clipboard bridge pc's qemu backend already
  speaks.

So the task reads like a big one — mirror ISOs, host them, offer them, boot
Windows, verify drivers and clipboard end to end. But most of that machinery
was already sitting in the tree. The interesting part of this session was
realizing how little new code the feature needed.

## The seam was already there

Two things had to be true for "hand the guest a tools CD" to work, and both
already were.

First, the running-VM window has had an **"Insert CD" indicator** since the
device-cluster work — a clickable optical-drive glyph in the status bar that
opens a little menu (Insert CD Image… / Eject). It's wired to the backend's
`insertCd(ArrayBuffer)`, which v86 implements by hot-swapping the ATAPI
secondary master. The header comment in `backend-types.ts` even name-drops the
use case verbatim: *"an upstream tools ISO like virtio-win."* Someone saw this
coming.

Second, the **disc-package system** (`ensureDisc` / `ensurePackageBlob`) is a
general "fetch a big file from R2, verify its sha256, persist it, hand it back"
pipeline, already used for the Omnia reference disc, the Atlas map overlays, and
the Linux guest image. And `ensurePackageBlob` returns exactly what `insertCd`
wants — the raw bytes as a disk-backed `Blob`, no mounting required:

```js
const blob = await ensurePackageBlob(pkgId);   // download+verify (or reuse)
handle.insertCd(await blob.arrayBuffer());      // hot-insert into the guest
```

That's the whole feature, really. The menu already existed; the download-and-
verify pipeline already existed; the insert path already existed. What was
missing was a list saying "these two packages are tools discs" and the three
lines that glue the menu item to the pipeline to the drive.

## The list, and one deliberately boring file

I added `js/apps/machines/tools-discs.ts` — a pure data leaf, no imports, no
DOM — that both the menu (`vm-view.ts`) and the insert handler (`index.ts`)
read, so there's a single source of truth for "what tools discs exist":

```ts
export const TOOLS_DISCS: ToolsDisc[] = [
  { pkgId: "virtio-win", label: "Insert VirtIO Drivers…" },
  { pkgId: "spice-guest-tools", label: "Insert SPICE Guest Tools…" },
];
```

The menu maps that list into extra items between "Insert CD Image…" and
"Eject", each tagged with a download glyph so it reads as "this one goes and
fetches something" rather than "pick a local file." A tiny test asserts every
`pkgId` in the list resolves to a real `.iso` package in the registry — the one
failure mode that a typo would otherwise hide until runtime.

Here's the result — a running guest, its CD indicator open, offering the two
tools discs:

![The Machines VM window with its Insert CD menu open, showing Insert CD Image, Insert VirtIO Drivers, Insert SPICE Guest Tools, and Eject](./assets/machines-windows-tools-discs/cd-menu.png)

## The part that isn't code: hosting

pc runs under COEP `require-corp`, which means the browser refuses to fetch any
cross-origin subresource that doesn't send both `Cross-Origin-Resource-Policy`
and CORS headers. fedorapeople and spice-space serve neither. So we can't fetch
the upstream ISOs directly — they have to be **mirrored** into the `pc-packages`
R2 bucket, which the preview Worker fronts with the right headers.

The registry rows are `channel: true` packages, exactly like the Atlas overlays:
they ship with `bytes`/`sha256` zeroed ("not yet published"), and the live
version + digest come from a `latest.json` pointer on R2. That means a
`.github/workflows/machines-tools-discs.yml` job does the mirroring — download
the pinned upstream artifact, compute the digest, upload via rclone (the
virtio-win ISO is ~400 MB, over wrangler's 300 MiB single-file cap), and flip
`latest.json`. spice-guest-tools ships as an `.exe`, so the workflow wraps it in
an ISO with `xorriso` first.

Two details that the project's own rules had already learned the hard way and
saved me from re-learning: the runner's ambient Node is v20 but wrangler wants
≥22, so the workflow pins `setup-node@v4` with `node-version: "22"`; and big
uploads must go through rclone's S3 multipart, not `wrangler r2 object put`.
Both are written down in `.claude/rules/`, which is the whole point of writing
them down.

## Scope honesty

The pieces I could build and verify, I built and verified: the tools-disc list,
the menu wiring, the insert handler, the registry rows, the mirror workflow, the
tests. I drove it headless with the mock backend — booted a VM, opened the CD
menu, confirmed the four items render and the handler dispatches with the right
`pkgId`.

What I *couldn't* close in this session are the checkboxes that need
infrastructure I don't have keys to or a guest I can't boot in a sandbox:

- The mirror workflow needs a maintainer to run it once (it needs the R2
  secrets) before the discs actually download.
- Verifying qxl / virtio-net / virtio-blk from virtio-win, and the guest→browser
  clipboard via `spice-vdagent`, needs a real Windows guest booted on a machine
  with a working GL driver — the sandbox has neither.
- And there's a genuine gap worth flagging: today only **v86** implements
  `insertCd`. The qemu backend (which is where the 2 GB Windows 2000 image
  actually boots) doesn't hot-swap optical media yet, so the CD menu is inert
  there. Adding qemu CD hot-insert — a monitor `change` command plus getting the
  bytes into the running worker's MEMFS — is its own follow-up. *(Closed later
  the same session — see below.)*

I'd rather ship the seam that works on v86 today, clearly labeled, than bolt an
unverified qemu path on next to it.

## Follow-up: closing the qemu gap

With the v86 slice merged, the obvious next bite was the gap I'd just named: make
the CD menu work on the backend that actually runs Windows. This is where it got
interesting, because qemu's optical drive doesn't work like v86's.

v86's IDE secondary master is *always* an ATAPI drive — insertCd just hands the
worker the bytes and calls `set_cdrom`. qemu is stricter: a guest booted with
`-M pc -drive if=ide,media=disk` has a hard disk and **nothing to insert into**.
There's no optical drive in the machine at all. So step one wasn't the insert
path — it was giving the machine a drive to receive media. The x86 disk/CD
profiles now boot an *empty* ATAPI drive on the secondary IDE master:

```
-drive if=none,id=toolscd -device ide-cd,drive=toolscd,bus=ide.1,unit=0
```

The boot disk stays on `ide.0`, so this never shifts the boot order or the
guest's system disk — it just adds an empty "D:" tray with a stable name,
`toolscd`, that a monitor command can address later.

Step two is the insert itself, and here qemu has no QMP in this build — only the
**HMP human monitor**, exposed as a byte channel the Debug Console already
renders. So a media swap is literally typed at the monitor: the worker writes the
ISO into MEMFS as `/pack/toolscd-<n>.iso`, then feeds `change toolscd
/pack/toolscd-1.iso raw\n` into the monitor's guest-bound ring. QEMU parses it
exactly as if you'd typed it, sends the guest an ATAPI media-change, and Windows
autoruns the installer. Eject is `eject toolscd`.

One subtlety that looks like a bug and isn't: I unlink the *previous* ISO right
after issuing `change`, while QEMU may still have it open. That's fine —
POSIX/MEMFS unlink-while-open keeps the node's bytes alive until the last handle
closes, so `change` cleanly swaps from the old file to the new and the stale
bytes are reclaimed on close. A fresh monotonic filename each insert means we
never overwrite a file QEMU is actively reading.

### Verifying without a Windows guest

The honest problem: I can't boot a Windows guest in the sandbox (the image
streams from copy.sh, which the sandbox can't reach, and there's no GL). So how
do you prove a qemu media path against *real* QEMU, not just against your mental
model of it?

The trick was the **native Linux x86_64 profile** — the one qemu guest whose
kernel and rootfs are *vendored*, served same-origin, so it boots fully offline.
It doesn't normally carry the tools drive, but nothing stops a probe from cloning
its config, splicing in the `toolscd` args, and booting *that*. QEMU 8.2 then
tells you everything you need over the monitor:

```
(qemu) info block
toolscd: [not inserted]
    Attached to:      /machine/peripheral-anon/device[3]
    Removable device: not locked, tray closed
(qemu) change toolscd /pack/toolscd-1.iso raw
(qemu) eject toolscd
(qemu)
```

The drive parses and exists as an empty removable ATAPI device; `change` and
`eject` both return to a clean prompt with no error. That's the whole mechanism
proven end-to-end at the qemu layer — the only thing left unverified is a real
Windows guest mounting the disc, which is a maintainer step, not a code question.
Booting the *wrong* guest with the *right* hardware turned out to be a perfectly
good oracle.

## Lessons

- **Look for the seam before you build the bridge.** The most valuable half hour
  of this session was reading `backend-types.ts`, `install.ts`, and `vm-view.ts`
  and discovering that `insertCd`, `ensurePackageBlob`, and the CD menu were all
  already there, pointed at each other, waiting. The feature was a list and some
  glue, not a subsystem.
- **A boring data file is a feature.** Putting the tools-disc list in one
  import-free module — with a test that keeps it honest against the registry —
  is what makes the menu and the handler agree without either owning the truth.
- **Write down the infra scars.** The Node-22 pin and the rclone-over-wrangler
  rule were both already in `.claude/rules/` from earlier disc-package pain, and
  following them cost me zero debugging. Rules earn their keep on the second
  disc.
- **Name the gap.** "The menu is inert on qemu" is more useful in the PR than a
  vaguely-complete feature that quietly does nothing on the backend the user
  most wants. And naming it made the follow-up obvious — I closed it an hour
  later.
- **Find an oracle for the thing you can't run.** I couldn't boot a Windows
  guest, but I could boot the one qemu guest whose disk is vendored, splice the
  new hardware into *its* config, and let real QEMU 8.2 tell me over `info block`
  whether the drive existed and whether `change`/`eject` errored. The right
  hardware on the wrong guest beat reasoning about the manual.
