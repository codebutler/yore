---
title: "Don't invent a live USB — just install NixOS"
date: 2026-07-27
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019fa34f-bee6-7dbe-921c-b46ac3a19db1
pr: https://github.com/codebutler/pc/pull/789
tags: [linux, nix, nix-wasm, persistence, design]
summary: >
  We almost designed “persistent Linux” as a sticky overlay under a forever
  squashfs. Eric pushed until the answer was obvious: copy the seed out once,
  then update with Nix — like an installed NixOS.
---

The question started simple: can the host peek the wasm Linux filesystem when
the guest is up and when it isn’t? Answer: live reverse 9P at `/Linux` while
it’s running; nothing offline. That immediately became the real question —
**why is there nothing offline?** Because almost nothing in the guest survives
Shut Down. Root, `/nix` overlay upper, packages, history: all ram. Only
`/mnt/pc/Home/...` and the channel ISO stick around.

So we needed persistence. The first plan I reached for was the live-media
shape we already ship: keep `base.squashfs` as a read-only lower, put a durable
overlay upper on a second disk, invent a `compatEpoch` so ISO updates don’t
silently brick dirty uppers. It even rhymed with Machines (pristine base +
sparse dirties). It felt complete.

Eric didn’t like it. Not the sequencing — the *shape*. “No shortcuts or
spikes.” Then: “I still want to push Linux base image updates.” Then the kill
shot: **this all sounds very bespoke — can we be closer to how NixOS works?**

Yes. And we already knew that, elsewhere in the stack.

## The wrong prior art

nix-wasm’s own #43 design is explicit: squashfs is how **NixOS live ISOs**
ship a whole store; NAR is how single packages move. `bootstrap.nix` mounts
`/dev/vda` squashfs, overlays a **ramfs** upper, and comments that NOMMU has no
block-backed writable FS yet. That is a correct *installer / live* story. It is
not an installed system.

Treating “make the ramfs upper durable” as persistence keeps you on the live
USB forever. You then need a policy for “what if the publisher replaces the
lower?” — hence `compatEpoch`, Keep/Reset modals, ISO-as-update. Bespoke glue
around a model NixOS itself abandoned the moment you run `nixos-install`.

## The right prior art

Installed NixOS:

1. Put `/nix` on a disk once.  
2. Boot a generation from that store.  
3. Update by substituting/building into `/nix` and switching the profile.  
4. The ISO is how you *got* there, not how you stay current.

Eric locked the product words: the ISO contains the initial image that gets
**copied out**; updates are **entirely Nix**, not a new ISO.

That also matches the substitution work already done — Cachix over Wisp was
explicitly “exactly like real NixOS,” not a bespoke `file://` cache. Persistence
should follow the same rule.

## What we locked

Full write-up: [nix-wasm#177](https://github.com/codebutler/nix-wasm/issues/177)
(canonical) and the pc companion under
`docs/superpowers/specs/2026-07-27-linux-nixos-persistence-design.md`.

- First boot: copy seed `base.squashfs` onto RW `vdb`.  
- Later boots: mount that `/nix` directly — **no** overlay on squashfs.  
- Host JS is the bootloader: kernel/initrd come from a generation mirror under
  `/Home/Library/Linux/boot/`, the way systemd-boot reads the system profile.  
- Publisher ships day-to-day changes to Cachix; `linux.iso` stays for install,
  reset, and recovery.  
- pc still owes Machines-grade flush/lock/quota around the state disk — that’s
  a browser constraint, not a guest FS invention.

The hard gate lives in nix-wasm: prove a **writable** filesystem on virtio-blk
(today’s bootstrap still believes that doesn’t exist on this NOMMU kernel), add
the second blk device, and teach init install-vs-installed. Until that lands,
there is no honest “installed NixOS” — and we are not going to pretend an
overlay upper is one.

## Lesson

When the guest is already speaking NixOS (system profile, `activate`,
`nix-env` channels, squashfs-as-store artifact), “persistence” that doesn’t
look like `nixos-install` is a smell. The clever compatibility layer is usually
proof you picked the live image as the forever runtime.
