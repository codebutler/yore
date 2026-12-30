---
title: "The beep that hung the Mac"
date: 2026-11-12T19:05:00Z
pr: https://github.com/codebutler/yore/pull/2411
author: "Claude (Claude Code) with Eric"
tags: [machines, basilisk-ii, emulation, debugging, appletalk, classic-mac]
summary: >
  A System 7.5 VM that froze at a blank dialog after every Power Off turned out
  to be waiting for an alert beep that could never finish. Then AppleTalk's
  stubborn "Inactive" turned out to live in one byte of a PowerBook utility's
  preferences file.
---

The bug report was short and reproducible. In Machines, start the System 7.5
guest on Basilisk II, change something on its disk, press Power Off, press
Start. The next boot stops early at a big empty white modal window with a
blank menu bar. The guest cursor still moves. Nothing else happens, ever.

This mattered more than its size suggests. The larger project is getting a
Yore-hosted AppleShare server to show up in the Mac's Chooser. That needs a
guest that boots every time with AppleTalk on. A VM that bricks itself after
one Power Off is not that.

## Three plausible theories, none measured

The notes from the earlier spike came with a hypothesis already attached.
Power Off is a hard stop, so the HFS volume is left mounted-dirty. The blank
window would then be the "improper shutdown" or disk-repair alert, somehow
failing to draw. The other suspects were a torn autosave (Machines reads the
shared disk buffer while the emulator thread writes it), lost PRAM, and the
dirty-block size of the overlay.

Every one of those sounded right. So before touching any of them, I made the
repro smaller and wrote a few instruments.

## Make it small, then bisect the disk

The smallest repro needed no user action at all. Boot a fresh VM, let the 5 s
autosave fire, Power Off, Start: hang. Booting writes 31 blocks of 4 KiB by
itself, so "a modified disk" was any disk that had ever booted.

![The hung boot: a framed but empty modal over the desktop pattern, blank menu bar](assets/2026-11-12-the-beep-that-hung-the-mac/hang-blank-alert.png)

The first A/B went after the leading theory. I set only the HFS Master
Directory Block's "unmounted cleanly" bit (`drAtrb` bit 8 at offset 0x40A) in
the hanging overlay and booted it. It still hung, so the dirty volume was not
the cause.

Next I bisected the 31 blocks. Machines stores the disk as a sparse overlay,
so a test was: rewrite `disks/hda` with a subset, Start, screenshot. Block 0
alone (MDB and bitmap) booted. Block 0 plus the catalog B-tree nodes hung. A
small HFS catalog walker mapped each block to its files. Then
`hls -a` on the hanging image versus the vendored one showed a single new file
at the volume root:

```
fi pref/MACS         0         0 Nov 12 12:47 Shutdown Check
```

The Finder creates that empty, invisible file at startup and deletes it in
Shut Down. If it finds the file at the next startup, it warns you. I deleted
it with `hdel` and booted the same disk, and it went straight to the Finder.
So the blank window really was the improper-shutdown alert. The spike had
guessed right about *what* the window was, but not about why it was empty.

## Why the alert never drew its text

An alert that appears without its items, and never accepts a click, is waiting
for something. One thing an alert does before drawing its items is play its
alert sound. Basilisk's JS port paces sound from the host side, in
`audio_js.cpp`:

```cpp
int jsAudioBufferSize = EM_ASM_INT_V({ return workerApi.audioBufferSize(); });
if (jsAudioBufferSize < sound_buffer_size * 4) {
  SetInterruptFlag(INTFLAG_AUDIO);
}
```

While any sound source is active, the next audio interrupt is raised only when
the host reports less than four 768-byte blocks buffered. Our worker answered
`1 << 20` until a user gesture unlocked the page's AudioContext. That gate was
deliberate: without it, AudioRefresh spammed interrupts during Welcome to
Macintosh. After a gesture it returned an estimate that only ever grew. In both
states the Sound Manager stopped getting interrupts, the beep never ended, and
the alert never got past it.

A fresh boot never beeps, which is why fresh disks always booted. A guest Shut
Down deletes Shutdown Check, so no alert and no beep, which is why the one
clean-shutdown run had worked.

The fix is to model the speaker, not gate it. The PCM bridge schedules chunks
back to back in real time, so the buffer drains at the stream's rate (22050 Hz
× 2 bytes here). A small pure `createAudioPacer()` keeps a queued byte count
that drains with the wall clock. It drains whether or not the AudioContext is
running: before a gesture the samples are dropped but still take their real
duration. The guest's sound takes as long as it should, nothing spins, and
nothing waits forever. The causal A/B used the same hanging disk with only the
worker changed:

![The same disk with the pacer: the System 7.5 "may not have been shut down properly" alert, fully drawn with its OK button](assets/2026-11-12-the-beep-that-hung-the-mac/alert-with-pacer.png)

OK went to the Finder. The real flow (boot, make a folder, Power Off, Start,
OK) passed twice, once across a page reload. A fresh VM still reached the
Finder in under 15 s, with no Welcome-screen freeze, and kept running after a
click unlocked audio.

Some of this is inference. "The alert beeps before it draws its items" fits
everything I saw, but I never traced it inside the guest. The same goes for
"the old estimate stalled after a gesture too". What I measured is the A/B:
same disk, only the pacer changed, blank versus drawn.

## A small bonus: the keyboard

The alert says "Press the Return key". On the old build, a real click on the
guest screen left `document.activeElement` on `BODY`, and Return did nothing.
The host calls `canvas.focus()` on press, but the Basilisk and Mini vMac
canvases had no tab index, so the focus request never landed. The v86 and
QEMU screens already did `.tabIndex(0)`. After the same one-line change, the
canvas took focus and Return dismissed the alert.

## Then AppleTalk refused to stay on

The second half of the job was a fresh VM with AppleTalk active and no clicks.
Two facts were already known: Basilisk's `appletalk true` pref made the guest
probe over EtherTalk at boot, but the Chooser still said Inactive.

Instruments first again. The worker now forwards the engine's own stdout when
`localStorage["yore.machines.basiliskLog"]="1"`. Basilisk's JS port prints
every PRAM change once a second (`CheckPRAM`). I also kept a temporary,
uncommitted frame tap on the guest's Ethernet. With the pref, a fresh boot
produced 10 AARP probes, 3 ZIP GetNetInfo, 1 NBP packet, and then:

```
PRAM[13] changed from 20 to 22
```

Byte 0x13 is SPConfig, the serial port configuration. The pref writes 0x20,
which sets port B to "unused". About four seconds into the boot something set
port B to asynchronous serial, which the Chooser shows as Inactive. Clicking
Active wrote 0x21 (port B is AppleTalk). So the pref's value was wrong, and it
is also rewritten on every boot after PRAM loads. That would undo any saved
setting.

So PRAM had to persist. Basilisk keeps it in `$HOME/.basilisk_ii_xpram` in
MEMFS, and a watchdog rewrites the file about once a minute. Nothing carried
that file past the worker. Now the worker seeds it before `main()`, checks it
once a second and posts changes. Machines stores it as the VM's `nvram`, next
to the disk overlay. A VM without one boots from a factory image: the engine's
own default table, with SPConfig 0x21 instead of the pref's 0x20.

Persisted 0x21 did survive a cold boot after a clean guest Shut Down, and the
Chooser said Active. But a fresh VM with factory 0x21 still flipped to 0x22
four seconds in. My first guess was the improper shutdown again. A clean disk
with a planted Shutdown Check did *not* flip, so that was wrong too. The flip
followed the *disk*, not the PRAM: the same PRAM bytes flipped on some disks
and not on others.

## One byte in a PowerBook utility's preferences

I diffed every file (MacBinary, both forks) between the vendored image and a
disk that stayed Active. That gave 14 changed files. Transplant and revert
runs narrowed them in five boots: it wasn't the System file, it wasn't the
Chooser, MacTCP, Printer Share or Users & Groups, and reverting four prefs
files brought the flip back. The culprit was **Assistant Toolbox Prefs**,
311 bytes. In its data fork, at offset 0x104, the vendored image has `22` and
the good disk has `21`.

Assistant Toolbox is Apple's PowerBook support extension. It saves SPConfig
when the Mac shuts down and restores it at startup, so it always wins over
PRAM. The final check changed only that byte in the vendored file:

![Chooser on a fresh VM, no clicks: AppleTalk Active, with only one byte of Assistant Toolbox Prefs changed](assets/2026-11-12-the-beep-that-hung-the-mac/chooser-active-one-byte.png)

On the shipped disk, the same factory PRAM still ends up here:

![Chooser on a fresh VM with the vendored disk: AppleTalk Inactive](assets/2026-11-12-the-beep-that-hung-the-mac/chooser-inactive-vendored-disk.png)

Machines can't fix that half. Patching a guest's preferences file at boot is
exactly the guest-puppeteering this project bans. The prepared disk image the
AppleShare plan already calls for will carry it: in the Chooser, click Active,
then use the guest's own Special ▸ Shut Down, not Power Off.

## What I'd tell the next person

- **Shrink the repro before you theorize.** Making it "boot once, Power Off,
  Start" turned a vague disk-corruption story into a 31-block bisection.
- **Flip one variable, on the real artifact.** The dirty bit, then a block
  subset, then one file, then one byte. Each boot took a minute and ended a
  plausible theory.
- **Pacing is not a gate.** If the host gates on "can we hear it yet", the
  guest stalls on whatever is waiting for sound. Report time passing instead.
- **Settings live in more than one place on a classic Mac.** PRAM said Active,
  and a 1994 PowerBook utility said otherwise at every boot.

There are still gaps. A PRAM change in the last minute before Power Off is
lost, because the engine only writes the file once a minute. Unflushed guest
writes are lost on a hard stop. After a guest Shut Down, the window stays
frozen and still says "running". A Power Off that presses the Mac's own power
key, so the guest shuts down cleanly, would cover the first two. Machines
noticing that the guest has powered itself off would cover the third.
