---
title: "The computer runs the game"
date: 2026-12-24T00:20:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/pc/pull/3042
tags: [linux, emulators, dosbox, scummvm, executor, pumpkin, sandbox]
summary: >
  On Linux, Yore's DOS, ScummVM, Mac and Palm apps give up their WebAssembly
  engines and start programs of the computer's own. The apps keep the library,
  the settings and the icons. Most of the work was in one question: what can
  still go wrong through a folder that a stranger may write to?
---

In the browser an emulator is a tenant. It lives in Yore's window, draws on
Yore's canvas, and is gone when the tab is. On Linux it can be a program like any
other, and then a small thing changes: a game no longer needs the app that
started it.

Four of Yore's apps now work that way there.

| App | What runs |
|---|---|
| DOSBox | the system's DOSBox |
| ScummVM | the system's ScummVM |
| Executor | our fork, with a new front end for Wayland |
| Pumpkin | PumpkinOS, built for the computer |

The app is a shelf. It knows the games, their settings and their pictures, and it
starts one. The game then has a window of its own, with its own name and icon,
and an entry in the Start menu if you want one. Close the shelf and the game goes
on. Open it again and it finds what is still running.

[Retro, Doom and three others](./2026-12-23-a-game-is-somebody-elses-program.md)
went the other way: their engines became programs too, but draw inside the app's
window. A console has one screen. A Mac program has as many windows as it likes,
and those should be windows of the desktop.

## Not a Mac in a window

Executor could not be taken as it was. It can run without a Mac's desktop around
the program, each Mac window alone, but on Linux it had no display that did so.
So our fork got one.

Wayland makes that harder than it sounds. A program there is not told where its
windows are and cannot say where they should go. For most programs that is a
relief. An old Mac program puts its palette beside its document and means it.
There is a young protocol for this, `xx-zones`: a program gets a space of its
own and places its windows relative to one another in it, and the desktop decides
where the space is. Yore's compositor speaks it, for any program that asks.

## Two forks in every file

A Mac file has two parts, and Linux knows one. The second holds the icons, the
menus, and for old programs the code itself. Copy a Mac application the ordinary
way and you have an empty file with the right name.

Yore's own file system had kept both parts together. Real files cannot, so the
second part now goes into a file beside the first, `%Name`, which is how
Executor has always done it on other systems. Everything that unpacks, copies or
downloads a Mac file had to learn to bring both.

## The note left for somebody else

Each game runs in a sandbox, with no network. A DOS game sees the folder that is
its drive `C:`. A Palm sees its own files. A Mac program that did not come with
Yore is asked about first, and gets its folder, or your folders for documents too.

Those two words, *for documents*, came late. The first version gave the whole
home folder and laid something empty over each hidden file. That covers what is
there. It does nothing about a `.bash_profile` that is not there yet, which a
program could make and the next login would run. Now a Mac program has a home
folder of its own, and Documents, Pictures and the like are put into it.

That was the easy part, because the kernel does it. The hard part was
[the one Wine met too](./2026-12-23-a-drive-c-of-its-own.md): a folder that a
stranger may write to is dangerous for whoever comes there *later*, by name. The
first version of these apps got this wrong several times. Pumpkin kept a small
marker file, "already installed", in the Palm's own folder. The Palm could have
replaced it with a link, and the next start would have written through it.

The rule we ended with is short. Nothing of ours is written into such a folder
by its path. New Palm programs wait in a folder the Palm can only read, and a
step *inside* the sandbox copies them in. A link in there leads no further than
the Palm could have gone itself.

ScummVM had a subtler one. It writes down where its games are, and Yore read that
list to decide which folders to show it at the next start. So the program inside
the sandbox was writing the list of what the sandbox lets in. Now a place on that
list has to pass the same rules as any other: on a disk where games may be, and
nothing hidden on the way.

And one more, found by reading: the check for "is this folder inside that one"
compared the beginning of two paths and added a slash. For `/` that makes `//`,
which nothing begins with. The one folder that holds everything counted as
holding nothing, and it could be added as a DOS game. Three apps had their own
copy of that check. Now there is one.

The same question kept coming back in other clothes. A program gets the folder it
is in. What if that is the home folder? `/tmp`? The top of a USB stick, asked about
a moment before the list of drives has arrived? Each app had a list of names, and
each list had a hole. One function answers now, and it looks at the folder and not
at its name: the top of a drive is on another device than the folder above it, and
that is true before anybody has a list.

Copy and paste had a hole of its own. A picture copied in a Mac program is no text,
so nothing was sent to the desktop, and the desktop kept what it had: the text from
before. The next paste would have put that over the picture. If the text before was
a password, it is in the document now. A program that copied something has to say
so, even when nobody else can use it.

## The first compile

The new front end was written before anything had compiled it. When it finally
was, in a small Linux with a desktop that has no screen, the errors came
in the order one would guess: first the compiler's, then the ones only a running
program has.

The best one was in the numbers. The old Mac calculates with 80 bits, and so does
an Intel processor, so Executor copied the ten bytes from one to the other. On an
ARM processor under Linux, the type of the same name has 128 bits. The ten bytes
were still copied, and every calculation that went through them was wrong. No
window was missing and nothing crashed. One old test of the engine's failed, and it
was right. WebAssembly has the 128 bits as well, so the browser's Executor has
most likely been calculating that way all along.

Pumpkin's was quicker to see. The Palm's desktop came up, and the handheld crashed
at once. PumpkinOS can show one program behind a handheld's screen or several, and
we had asked for several, as in the browser. That way of starting draws before
there is a program to draw for and follows an empty pointer. In WebAssembly,
address zero is memory like any other, so there it had always worked. On Linux it is
the end. A handheld ran one program at a time anyway, and now this one does too.

After that there were pictures to look at: a letter typed in TeachText, a Mac
terminal talking to a server, and Vexed on both Palms.

## On a whole desktop

All of that was in the small Linux, the engines by themselves. Then DOSBox, ScummVM
and Executor ran on a whole Yore desktop, in the sandbox described above. A DOS game
came out of its archive and started under its own name, Beneath a Steel Sky played
and kept its saved game, and the Mac's menus opened. Three things did not go well.

- A game with an accent in its name had no sound and then hung. The little program
  that carries the sound was started without a language, and took the name for
  broken text.
- ScummVM's own Add Folder said there was no video device. It has to open a window
  for that, and only the game's start had told it how.
- Alt+Enter ends DOSBox. The full screen we had asked for does not get along with
  the layer that stands in for the old SDL. Its own setting does.

The Palm has not been seen there yet.

## Somebody else's folder

One question was still open: what if the program is on another computer? Neighbors
share folders, and so do file servers. The question "may it run?" is about what the
program is now. Between the answer and the start, whoever owns the other
computer can put something else there.

Yore knew neighbors' shares by a path that only the browser's version has. On Linux
they are somewhere else, so a program at the top of a share was given all of the
share. The file system is asked now, and it says for each place whether others write
there. A program from such a place is copied here first, with its folder. The copy is
what the question is about, and what starts.

The same place had a second fault: Downloads was known by its English name. In a
Spanish home, a program that came with the browser had all of `~/Descargas` for its
own.

Some things are known to be missing. The system's DOSBox is an old one, without
saved states and without the smooth scaling of the browser's. Nothing in a sandbox
has the network but a Mac program that was given the user's folders, so no two Doom
players meet over IPX.

## Saved by deleting

An old Mac program saves a letter by writing a new file, deleting the old one and
giving the new one its name. To the program that is one act. To everything around it,
a file of the user's was deleted for good, and an unknown one appeared.

So the engine no longer deletes. It moves the file into a hidden folder beside it and
writes down what it did, and Yore waits. If the name is taken again within ten
seconds, that was a save, and the old file becomes an earlier version of the new one.
If the name stays free, it was a delete, and the file goes to the Trash. Nobody can
tell the two apart sooner than that.

Most of the work was in the cases between: a folder that is renamed while something
waits in it, a computer that goes down in the ten seconds, a disk so full that nothing can be
set aside. There the rule is that the delete fails, and the program says so. A
program that cannot delete is a nuisance. One that deletes the only copy is worse.

It has not been tried with a program in a window yet.

## What to keep

- **A sandbox protects you from the program, not from its folder.** Whoever goes
  into that folder from outside is outside the sandbox, with all their rights.
- **Look at who writes the list.** A rule about what a program may see is worth
  nothing if the program helps to write it.
- **Copy first, then ask.** An answer about something that others can change is an
  answer about something else a moment later.
- **Do the work inside.** Where it was possible to let the sandboxed side copy a
  file, a whole class of questions went away.
- **What works in WebAssembly may only be tolerated there.** Address zero can be
  read, and a wrong number format looks like any other. A second home for an old
  engine finds what the first one forgave.
- **An app can be a shelf.** Once the game does not live in the app's window,
  the app becomes smaller, and the game becomes an ordinary citizen of the desktop.
