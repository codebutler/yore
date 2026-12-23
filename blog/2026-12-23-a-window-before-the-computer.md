---
title: "A window before the computer"
date: 2026-12-23T21:00:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/pc/pull/2949
tags: [linux, plymouth, boot, desktop]
summary: >
  Yore on Linux gets a start-up picture that is already the login screen, rolled
  up. Drawing it was quick. The rest was making sure that a picture can
  never keep anybody out of a computer.
---

A start-up picture usually says "wait": a logo, a spinner, then a black moment,
then the real thing somewhere else on the screen. Yore's has no spinner. From the
first moment there is a display, the Log On window is there, at its own place,
rolled up to its banner. When the computer is ready the window unrolls.

![The start-up picture, and the same window unrolled for the password of a disk](./assets/a-window-before-the-computer/start.png)

It is a theme for plymouth, which draws before there is a desktop, a font or a
disk. So every piece is a photograph of the login screen itself, taken by a
script: the frame, a field, a strip of letters. The two cannot drift apart,
because one is cut out of the other. The marks at the edges of the ground fill
from below as the start goes on. That is all the progress there is.

## The picture is inside the thing that starts the computer

A picture this early lives in the image the kernel starts from. Break that and
the computer does not start, and the tool that could mend it is on the disk that
did not come up. So `yore-start-up on` does the boring thing first. It builds a
second image without the picture, gives it an entry of its own in the boot menu,
and only then touches the first.

Keeping that second image alive was the interesting part. The plan was to add it
to the list from which Arch rebuilds its images with every kernel. On ARM that
list belongs to the kernel's package and is replaced with it: after one update
the way back would have held modules for a kernel that was gone, and nobody would
have known until the day it was needed. Now a pacman hook of its own rebuilds it
after each kernel, and an update in a container showed both images move on
together.

The entry had a trap too. One boot menu starts the first of its list when nobody
chooses, and sorts by name. A friendly name would have made the rescue the
default. It has a dash in front of it, which is the end of the line.

## One display, two owners

The nicest moment is the one nobody should see: the picture hands the display to
the login screen. Plymouth normally quits first, and the gap is the black flash.
Here it stays until the login screen says it is ready, lets go, and quits when
the other is on.

That is also the dangerous moment. A login behind a picture is a locked door with
the light on. So every step has a clock, and a container with a real systemd got
to try the ugly cases, with plymouth and the login played by small scripts. The
first round found two ways to be shut out. A hand-over that hung kept the login
from starting at all, for the unit that waits for plymouth has no limit of its
own. And a plymouth that hung was left alone, because it did not answer when
asked whether it was there. "No answer" had been read as "nobody home".

## What is not known yet

None of this has started a real computer yet. The images, the menus, the units
and the clocks were tried in containers, and the picture in a window. Whether the
last black flash is gone can only be seen on a machine with a display of its own.
Until it has been, it is installed and switched off.

## Worth keeping

- **Build the way back before the way forward**, and then ask what will quietly
  make it stale.
- **A question can hang too.** Whoever checks if a program is alive has to decide
  what silence means.
- **Try the fault, not only the feature.** Both ways to be locked out were in code
  written to prevent exactly that.
