---
title: "A drive C: of its own"
date: 2026-12-23T23:55:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/yore/pull/3042
tags: [linux, wine, sandbox, arm, emulation]
summary: >
  On Linux, Yore's Wine app now runs Windows programs in the system's real Wine.
  Each gets a drive C: that no other program sees. Wine does not hold a program
  back, so most of the work was what to put around it, and links turned out to
  be the hard part.
---

Yore has always had an interpreter of its own for Windows programs, because a
browser has nothing else. On Linux that is a strange thing to insist on. Wine is
there, more than thirty years old, and it runs far more than our interpreter ever
will. So on Linux the app keeps its name, its catalog and its question, and the
system's Wine does the running.

![PuTTY's configuration and licence windows on Yore's desktop on Linux. Windows' own blue title bar sits inside Yore's green frame.](./assets/a-drive-c-of-its-own/putty.png)

## Wine is not a wall

Yore asks before it starts a program that did not come with it, and offers two
ways: Run, where the program has its own folder and nothing else of yours, and
Run with My Files. In the browser the interpreter keeps that promise by itself.
A program can only do what the interpreter implements.

Real Wine is no such thing. A Windows program in Wine is a Linux process, and it
can make Linux system calls without asking Wine at all. Taking away drive `Z:`
hides your files from a polite program and from no other. Run therefore had to
hold against a hostile *Linux* program, and that is a job for the kernel:
bubblewrap, with no network, no D-Bus, no X11 and a list of allowed system calls.

The compositor had to learn something too. A program in front normally gets the
clipboard as it comes to the front. For a program kept apart, that hands over
whatever you copied last, perhaps a password. It now gets the clipboard when you
press paste, and not before.

Sound is missing from Run. The socket that plays also records, and we found no
proven way to give one without the other. So Run is silent, and says why.

Run with My Files has no sandbox. The question says plainly that the program can
then do whatever you can.

## Fifty-four seconds, once

Wine keeps a drive `C:` and a registry in a folder. Programs that share one share
everything in it, so each program should have its own. But making one takes a
while. The first attempt, with libraries that still carried their debug
information on a busy computer, was stopped after nearly four minutes with
2.2 GB on the disk. With them stripped, it took 49 seconds and 803 MB. Nobody
should wait that long for PuTTY, or pay for it once per program.

So it is made once for each version of Wine, inside the sandbox, and every
program's changes lie over it as an overlay. In the test machine that first
preparation took 54.3 seconds. After it, PuTTY's process was there in a fifth of
a second.

The sandbox is worth it even for that first step. A fresh drive `C:` links its
Documents, Downloads and Pictures to your real ones. Made where there is no home
to link to, they are ordinary empty folders.

## Trying it

The first picture from the test machine was black. That was not Wine: the screen
had gone to sleep. After moving the pointer there was PuTTY, whole: its tree, its
radio buttons, its About box.

The 7-Zip installer was the better test, because an installer is several
programs in a row and leaves things behind. It installed onto its drive `C:`, and
the entry it had made in Windows' Start menu was found and opened from.

![7-Zip's file manager, with its toolbar and four places, opened from the Start menu entry that its installer made. PuTTY is behind it.](./assets/a-drive-c-of-its-own/7-zip.png)

Wine's own settings opened in the place where PuTTY was running, and an `.msi`
came as far as its licence page. We did not install that one to the end.

This was the code that starts programs, driven by a script, with another
project's build of Wine for ARM. The app's own windows had not been through that
machine when this was written.

## Links

The review found no way out through Wine. It found ways out through *us*.

A program owns its folder, so it can put a link in there. Later, outside the
sandbox, Yore writes to that folder: the next version of a catalog program, a
library that belongs beside an `.exe`. If the name it writes to is a link to
somewhere in your home, Yore follows it, with your rights. The sandbox was never
broken. The program only left a note for somebody who was not in it.

Checking first and writing after does not help, because the program can swap the
file in between. The cure was to stop using names where it matters. Yore
opens the folder once, writes the new file where no guest can reach it, and
renames it in through the open folder. A rename replaces a link instead of
following it. Folders unpacked from archives lose every link, and a folder with a
way out is not started from; the message names the link.

This is not a Wine problem, and the fix is not in the Wine code. The DOS, ScummVM
and Mac emulators share the question and the sandbox, and so they share this too.
[They have a post of their own](./2026-12-24-the-computer-runs-the-game.md).

## ARM

Arch Linux on ARM has no Wine, so there is a recipe for one: Wine's own side in
ARM code, with FEX translating what the programs bring. The packages are not
published yet, and until they are, the app on ARM can only say what is missing.

Programs for Windows 3.1 are the exception. They need something of the processor
that Wine sets up only on Intel, so on ARM they still open in Yore's old
interpreter.

## What is not there

- Windows draws its own title bar inside Yore's frame. Two title bars are one too
  many, and that waits for Wine to accept the desktop's.
- The desktop places a program's windows, not the program.
- A terminal does not ask. `wine program.exe` is a command like any other.

## What we would tell the next person

- Ask what a compatibility layer *enforces*. Often it is nothing.
- A sandbox has two sides. What the trusted side does later, in a folder the
  other side could write to, is part of the sandbox.
- If the first picture is black, move the mouse.
