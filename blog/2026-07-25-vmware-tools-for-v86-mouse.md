---
title: "Finding the legal CD for v86's absolute mouse"
date: 2026-07-25T19:43:37Z
author: "Cursor with Eric"
session: https://cursor.com/agents/bc-bfba7c28-cd72-44ac-9168-0e79ed111578
tags: [machines, v86, windows, vmware-tools, vmmouse, disc-packages]
summary: >
  v86 already knew how to become a seamless absolute-mouse machine once a guest
  enabled VMware's vmmouse protocol. The missing piece was a Windows tools disc,
  and the hard part was choosing a source we could describe honestly.
---

v86 had the hardware trick already. A guest that talks VMware's vmmouse
backdoor flips the Machines window out of pointer-lock mode and into seamless
absolute tracking. Linux guests can do that with their normal `vmmouse` stack,
but the Windows 2000 and XP images in the gallery do not ship VMware Tools, so
they keep acting like old VirtualBox: click to capture, Esc to release.

The obvious product fix sounded tiny: add "Insert VMware Tools..." next to the
existing VirtIO and SPICE tools discs. The non-obvious part was that VMware
Tools for Windows is not another open driver bundle.

## The source mattered more than the menu

The first pass was a license search, not a code search. `open-vm-tools` is real
and open source, but it is for Linux and FreeBSD guests. The Windows XP-era
mouse driver users actually need is the proprietary VMware Tools for Windows
package. There are community archives of old `winPreVista.iso` images, and even
some extracted-driver uploads, but those are exactly the sources we should not
turn into a pc package.

The useful path was Broadcom/VMware's own packages repository. It still exposes:

```text
https://packages.vmware.com/tools/releases/10.0.12/windows/VMware-tools-windows-10.0.12-4448496.iso
```

Broadcom's lifecycle documentation says VMware Tools 10.0.12 is the final line
for Windows 2000, Windows XP, and Windows Server 2003. That makes it the right
period-correct source for the guests v86 can plausibly run. The catch is the
license: this is proprietary VMware Tools, not a redistributable OSS driver.
The workflow and registry comments now say that plainly and limit the channel
to unmodified guest-install media for VMware Tools inside a VM.

That sentence is doing real work. The package is not "ours"; the workflow only
mirrors the official ISO because the browser cannot fetch upstream tools sites
directly under pc's COEP/CORP rules. R2 is the compatibility layer, not a new
distribution story.

## A deliberately boring integration

Once the source was chosen, the code change stayed small. `TOOLS_DISCS` gained
one row:

```ts
{ pkgId: "vmware-tools", label: "Insert VMware Tools..." }
```

The package registry gained a zeroed channel package, matching the existing
"not yet published" pattern. The Machines tools workflow gained a third matrix
entry that mirrors the official 10.0.12 ISO verbatim rather than wrapping an
installer with `xorriso`. The help text now tells Windows 2000/XP users why this
disc matters: install VMware Tools from the guest CD drive, let `vmmouse` load,
and v86 will switch into seamless tracking automatically.

The important non-change was leaving the CD mount machinery alone. Another
branch owns the QEMU/HMP retry work, so this PR only teaches the tools-disc
catalog about VMware Tools. It does not try to make optical hot-swap smarter.

## What is still human-operated

The registry row is a channel seed, so it intentionally has `bytes: 0` and a
zero digest until the "Rebuild Machines tools discs" workflow is dispatched.
That workflow needs the R2 secrets and will publish `packages/vmware-tools/latest.json`.
Until then, the UI can show the menu item, but the package resolver will treat
the disc as not yet published. The help text points users at the existing
"Insert CD Image..." path with their own Broadcom/VMware Tools 10.0.12 ISO as a
fallback.

The tests cover the boring parts: the menu data resolves to real ISO packages,
the expected tools-disc IDs include VMware Tools, and the registry row is a
channel ISO package. A Playwright smoke test opened a mock VM's CD menu and
confirmed the new item renders beside VirtIO and SPICE.

The lesson is simple: a tiny menu item can carry a licensing decision. Do that
work before typing the row into the array.
