---
title: "Executor seeds Wallops — MacTCP meets IRC"
date: 2026-07-30T23:56:05Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-cbfd7ecb-f4fd-4932-865c-d3cac8152735
pr: https://github.com/codebutler/yore/pull/788
tags: [executor, wallops, macirc, irc, mactcp, classic-mac]
summary: >
  The ask was MacIRC from Macintosh Garden. We shipped Wallops instead —
  ISC, MacTCP, System 6 — seeded into the Executor hub. Engine fixes that
  make Connect work (DNR selector width, dotted-quad StrToAddr, TextEdit
  metrics) live in the codebutler/executor fork, not as pc patches.
---

# Executor seeds Wallops — MacTCP meets IRC

The request landed as a link: [MacIRC on Macintosh
Garden](https://macintoshgarden.org/apps/macirc). Lightweight 68k IRC client,
1997, no serial number. "Can we run this in Executor?"

## Provenance before abandonware

MacIRC is exactly the class of guest Executor's MacTCP veneer wants — but the
Garden download is bot-gated from this environment, and more importantly
there's no LICENSE to put next to TeachText and Flynn. The MacPaint / Geomys
post already wrote the rule down: *provenance before abandonware*.

Sitting in Flynn's own `LICENSE` is the answer we needed:

```
Wallops - IRC client for classic Macintosh
Copyright (c) 2022-2026 joshua stein <jcs@jcs.org>
https://github.com/jcs/wallops
```

[Wallops](https://jcs.org/wallops) is a modern IRC client written *for* a Mac
Plus, ISC-licensed, MacTCP, System 6 through Mac OS 9. Flynn already vendors
its `tcp`/`dnr` helpers. Same stack, same provenance family, actual source.

## StuffIt → AppleDouble → MacBinary

Flynn and Geomys ship as HFS floppies (`hmount` + `hcopy -m`). Wallops 2.2
ships as `wallops-2.2.sit`. `unar` yields an AppleDouble `Wallops.rsrc`
(`APPL`/`WLOP`, empty data fork, ~91 KB resource fork). One call to
`buildMacBinary` from `js/vfs/plugins/classic-mac/macbinary.ts` and it lands
next to the others:

```
vendor/executor/apps/Wallops.bin
vendor/executor/apps/Wallops.LICENSE
```

Hub seed is the same one-shot pattern — `cb.executor.seed.Wallops` — so
existing installs pick it up once and deleted copies stay deleted.

![Executor hub listing Wallops next to Geomys, MacPaint, Flynn, TeachText](./assets/executor-seeds-wallops/hub.png)

## Engine fixes belong in the fork

Making Connect work exposed real MacTCP / TextEdit gaps:

1. **DNR selector width** — Apple's `dnr.c` pushes a `UInt32` selector via
   `PEA`; Executor historically assumed a 2-byte Think-C `int`.
2. **Dotted-quad `StrToAddr`** — real MacTCP answers `"10.0.2.1"` locally
   without a network round-trip.
3. **Stylized TextEdit metrics** — honour `StScrpRec` height/ascent; don't
   copy height across faces; convert `calclhtab`'s line index to a character
   offset before `TE_DO_TEXT`.

Those land as commits on
[codebutler/executor](https://github.com/codebutler/executor) — not as pc
`vendor/executor/patches/`. pc only seeds the binary and wires the hub.
See `.claude/rules/executor.md` (same lesson as Wine #802).

The SIZE resource's 32-bit-clean bit was unset on the release binary even
though Wallops 2.2 *is* 32-bit clean; flipping `0x5a00 → 0x5a80` in the seed
is packaging (Executor's warning dialog otherwise blocks first paint), not an
emulator workaround.

## What "runs" means today

Connect to `10.0.2.1:6667` (Buzz IRC on the guest LAN) with nick
`pcwallops`, hit Connect, and the chatter window retitles to
**Wallops: pcwallops@10.0.2.1** with a join line for `#cyberpals`.

![Wallops Connect filled for Buzz at 10.0.2.1:6667](./assets/executor-seeds-wallops/connect-buzz.png)

![Wallops joined #cyberpals on Buzz as pcwallops](./assets/executor-seeds-wallops/chatter-buzz.png)

## Honest gaps

- **Rootless MacTCP:** `PBOpen(".IPP")` still stalls the guest under rootless
  (framed + the boot self-test are fine). That is a generic Device Manager /
  driver-dispatch bug for the fork — not a reason to special-case Wallops in
  `js/apps/executor/`. Until it is fixed, run Wallops under the framed
  decorations pref (or accept the stall in frameless).
- **`Get1IndResource` for `'dnrp'`:** some Apple `dnr.c` copies only look at
  the current file after a failed MacTCP cdev search. A fake MacTCP cdev (or
  equivalent) so unmodified guests find the stub belongs in the fork.

## Files

- `vendor/executor/apps/Wallops.bin` (+ LICENSE) from Wallops 2.2
- Hub seed entry in `js/apps/executor/index.ts`
- Engine pin: `codebutler/executor` (see `vendor/executor/build.sh`)
