---
title: "What the lock screen lets you hear"
date: 2026-12-24T00:10:58Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [linux, accessibility, wayland, security]
summary: >
  Giving Yore's Linux desktop a screen reader was a matter of handing on a tree
  it already had. The work was at the lock screen, where a picture covers
  everything and a reader does not look at the picture.
---

Yore draws its own windows. To a screen reader on Linux that made the whole
desktop one mute rectangle. The renderer had the answer all along: it keeps a tree
of every widget's role, name, state and value, which the macOS build already gave
to VoiceOver. On Linux that tree now goes out over the accessibility bus with
[AccessKit](https://accesskit.dev), and only while something is listening. Orca
gets the keys it asks for the way it does in GNOME.

That was the short part.

## A lock is a picture

A lock screen protects by covering. It is opaque, it is on top, and it takes the
mouse and the keyboard. None of that means anything to a program that reads the
tree of a window and asks its buttons to be pressed.

So the lock had to be thought through again as something that is *heard*:

- **What it did not know, it let through.** The desktop passes native events on by
  number, and the lock swallowed the ones it had been written for. A reader's
  "press this" and "put this text there" were new numbers. The rule is the other
  way round now: locked, everything unknown stops, and a press counts only for a
  control of the lock screen's own.
- **Requests come late.** A press asked for just before the lock can arrive just
  after it, and one asked at the lock just after unlocking. Whatever was asked on
  one side is dropped on the other.
- **The old tree stays told.** The windows from before the lock had been published
  already. They are taken back at the moment of locking, and a reader that starts
  later is not given them.

## The program that still had the keyboard

The review found what those rules had missed. The desktop stopped *sending* keys
to programs at the lock, and that had always been enough: a program cannot tell
that it hears nothing. But on Wayland the server also says which window has the
keyboard, and the window of another program was never told that it had lost it. It
went on calling itself the active one on the bus. A reader would have believed it
and read out the window behind the lock.

Taking the keyboard away at the lock was a small change. Looking for its like
turned up another: an open menu holds the keyboard before any window does, and a
menu of a panel was deliberately spared when windows change. It would have kept
the keyboard behind the lock, and a new one could have been opened there. The
server is told of the lock itself now, and gives the keyboard to nobody.

## Half a character

The other find had nothing to do with secrets. JavaScript's strings may hold half
an emoji: cut a title at the fiftieth unit and there it is. The native side read
the tree as strict JSON, refused all of it for that one half, and the refusal went
up through the desktop's main loop and ended it. Only with a reader on; the people
who would have met this crash are the ones who could not see what happened.

## A program that types for you

The same door opens for other programs. One that helps from afar can ask, through
the desktop portal, to use the mouse and the keyboard. Yore already had rules for
a person who does that from another computer, kept in one place: over at the lock,
over when a screen saver starts, waiting while a password is asked for. A program
goes by the same gate, not by a second one like it. It is named in the question,
has an icon in the tray for as long as it lasts, and ends with Ctrl+Alt+Home.

"Always allow" needed more care, because a program's name proves nothing. What is
remembered is a secret that the portal keeps for that program. The same name
without the secret is asked about again.

## What is not known yet

At the time of writing this has been written and reviewed, and not yet listened
to: Orca at a locked screen, started before it and at it, is the first thing to
try on a real machine. Known to be missing: the reader does not follow the caret
from character to character, and there is none at the login screen. Programs
publish their own trees, which the desktop cannot take back, so another program of
the same user can still read those behind the lock.

## To keep

- **Ask of a lock what it does with a kind of event nobody has thought of yet.** A
  list of what to stop is out of date with the next feature.
- **"It gets no input" and "it knows that it has none" are two things.** Others
  believe the second.
- **An aid's crash is met by those who need the aid.** Bad text belongs in the
  tests of anything that hands text on.
- **One gate.** A second set of the same rules is where the next hole will be.
