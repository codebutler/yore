---
title: "The question that waits"
date: 2026-12-23T17:05:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [wren, scripting, permissions, dialogs, wrench]
summary: >
  Scripts and Wrench apps are files, and files travel. Yore now asks once before
  a program that was not written on this computer first runs. The hard parts were
  finding one place to ask, deciding what "the same program" means, and stopping
  the question from answering itself.
---

A script in Yore is a file. It can sit in a folder, wear an icon, take a file
dropped on it, arrive on a disc or in a neighbor's shared folder. That is the
charm of it: a program is a thing you can hand to somebody. It also means that
some day you double-click a program somebody handed to you.

Yore already asked before a script controlled another app or signed something in
your name. It had nothing to say about the moment before that, when the program
simply starts. This work adds that question.

## Counting doors

The first version put the check where scripts are launched. Then came a list of
the other ways a program starts: the Start menu, the Run dialog, a saved item at
startup, a double-click, an alias, a drop on an icon, a row on the right-click
menu, a URL scheme, a message from another program, the terminal. Droplets and
apps made in Wrench each had their own path through that list. Checking at every
door meant a dozen checks, and the thirteenth door, written next year, would
have none.

The doors turned out to have one thing in common. Whatever opened them, the
program's text had to be read from its file first, and for a droplet or a made
app only two functions did that: one for scripts, one for apps. The check moved
there. Both call the same `checkMayStart`, and neither can give back a program
without it. A new way to launch one gets the question for free, because it
cannot get the text any other way.

That covers these two kinds of program, not everything that reads a script. Buzz
has a Scripts folder of its own and loads what is in it by itself, so it never
came through either function and had to be taught to ask. It starts with the
desktop, though, and nobody wants five questions at breakfast. Scripts it does
not know wait instead: the Console says how many, and the question comes when
you tick one.

The tests are written as a table of doors, each run against a real Wren VM. The
table is the part worth keeping: a new way in is one more row.

## What is "the same program"?

An answer has to be remembered for something. Not a path, since a file moves.
Not a name, since anybody can pick one. So the answer belongs to the text: a
SHA-256 of the program.

That raised a second question. A Wrench app can carry libraries, and a library
can change while the app's own text stays the same. One draft kept a digest for
each piece and trusted a library it had seen before. Review pushed back, and
rightly: a library that is harmless in one program is a different matter in
another. There is one digest now, over the text and every library it brings,
each with its length in front so no two arrangements look alike. Change
anything and it is a new program.

The other half is not asking about your own work. Scribe and Wrench note a
digest when they save something you wrote, so **Run** and **Make App** stay
quiet. Editing does not launder, though. If the text you started from was not
written here, saving a change to it does not make it yours. You can still say
Always, and then it is.

Scripts written before this change have no such note, so each of them asks once.
The first wording said where the file was in a tone that suited a virus scanner,
which is a poor way to talk about somebody's own old script. What we actually
know is modest, so the sentence is too:

![The question: Allow Sort to run? It may not have been written on this computer. Below it the file's path on its own line, then Never, Once and Always, none of them highlighted.](./assets/the-question-that-waits/run-script.png)

## The dialog that answered itself

The question worked, and the pictures looked right, and there was still
something wrong with it. Look at the buttons above. In the picture taken a day
earlier, **Always** was filled in with the accent color and had the focus,
because the shared dialog makes its OK button the default. That is what you want
from "Save changes?". Here it meant that an Enter meant for the window
underneath, landing a moment after the question appeared, was a permanent yes
that nobody had given.

So the permission question has no default. Nothing is highlighted, nothing has
the focus, and Enter and Space do nothing until you press Tab or reach for the
mouse. Escape and the close box mean "not now": the program does not start, and
nothing is remembered, so the next try asks again. "Never" is a real answer with
its own button, and it should not be what you get for closing a window.

All of Yore's permission questions about programs are drawn by one function, so
the change was made once and "Allow scripts to control Mail?" got it too.

## Links and curtains

A link is a door too. An address like `page:join?…` can sit on a page, in a chat
message or in a note, and following it used to do the thing it named: join the
document, connect to the host, follow the feed. Going through every kind of
address the desktop answers gave one rule. A link may open a window and fill it
in; the button in the window is still yours to press. Where there is nothing to
fill in, as with a shared folder, the link asks, and the answer Enter gives is
no. The same address can also hide in an ordinary web address, so one that names
another site first says which site, and which app it would open.

Screen savers were the odd case. One made in Wrench asked its question at the
moment it started, which is the moment it covers the screen. It is asked now
when you tick or preview it in Settings. When the desktop goes idle nobody is
there to ask, so a saver without an answer is passed over and another one plays.

## What I would keep

- **Put a check where the thing is obtained, not where it is used.** Uses
  multiply. There were a dozen ways to start a program and two ways to read one.
- **Remember an answer for exactly what was asked about.** The whole program,
  not its name, its place or its largest part.
- **A default button is an answer.** It is a convenience when both outcomes can
  be undone, and a mistake when one of them is a grant.
- **Say what you know.** "It may not have been written on this computer" is
  true of a stranger's script and of your own old one, and it alarms neither
  owner.
