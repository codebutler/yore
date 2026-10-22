---
title: "The bootloader copied what the host already had"
date: 2026-10-18T20:10:42Z
author: "Codex with Eric"
session: "codex:01a15051-f8cd-7793-955e-bf009a8e9a75"
tags: [linux, wasm, mmu, native, debugging]
summary: >
  Native MMU Linux appeared to stop just before the shell. Its init process was
  actually copying its own 50 MiB boot payload back to the host through slow
  software-MMU 9P, even though the host already had those bytes.
---

The native Linux window could look almost finished while its Terminal had no
prompt. The last visible line said that the installed system was mounting
`/nix` directly. Waiting longer did not clarify whether init was dead, a
device had stalled, or the shell was merely late. A window was on screen, but
there was no usable guest.

The first useful change was a smoke scenario that watched the **same console
session the visible Terminal opens**. It waited for `root@…#`, saved a screenshot
on either outcome, and reported the last guest line on failure. That removed a
false positive: opening a second console could reach a different getty while
the Terminal the user saw remained stuck.

The unmodified published MMU disc still failed that check after ten minutes.
Tracing init inside a disposable copy of the image showed that the `/nix` bind,
DHCP, and path selection all completed. A second disposable image skipped just
the bootloader export; it reached the prompt in about five minutes. The
blocking work was in `yore-bootloader.sh`: it copied a roughly 7.8 MiB kernel
and 46.7 MiB initramfs from the guest to `/Home/Library/Linux/boot` through
9P. Under the software MMU, that transfer progressed at roughly half a
megabyte per minute. More patience could eventually finish it, but a ten
minute boot was not a useful success condition.

The host already owned both payloads in the pinned image. For a first
activation of that baseline, or a later boot whose durable mirror matches the
selected system, it now presents the boot export directory as absent during
startup. The guest's bootloader sees no export target and continues to the
shell. Once the prompt appears, the host reveals the directory again, flushes
the state disk, writes a mirror from its existing kernel and initramfs, and
commits the installed state. Future in-guest generation changes can still
export normally. An explicit rollback leaves the directory visible so the
guest can synchronize its selected profile.

![MMU Linux reaches a root shell in the native Terminal](./assets/the-bootloader-copied-what-the-host-already-had/mmu-prompt.png)

Several smaller seams mattered. Native mode preference had used browser
`localStorage` directly, so the next native launch could forget an MMU choice;
it now uses the desktop storage host. The native VFS now shares its live-writer
registry with the progress reporter, and progress counts retained files for
the active memory mode. Guest console chunks are joined before interpreting
status text, preventing a fragment from replacing a complete line. A
`yore.linux.kernelDebug` flag leaves a way to see engine messages when a future
boot goes quiet.

The original MMU image reached a prompt on a fresh profile and on a second
launch from the saved profile. The original NOMMU profile still reached its
prompt. Lint, formatting, typecheck, and the full test suite passed. The
lesson is to measure the actual handoff before treating the last printed line
as the failing operation: init had moved on, and the slow work was a copy of
bytes the host already possessed.
