---
title: "The drive that was not a deletion"
date: 2026-12-23T21:20:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [sync, yorenet, files, data-loss, testing]
summary: >
  Folder sync took an unplugged drive for a wish to delete everything, on
  every computer. Looking for that one fault turned up a quieter one: a
  computer that had been away for a day brought back yesterday's files.
---

Yore keeps a folder the same on several computers. A plan for the Linux
desktop's network services needed one sentence about how safe that is, so the
engine got read with a single question in mind: when does it decide that a
file was deleted?

The answer was "when it is not there". That sounds right for as long as the
folder is an ordinary one. Put it on an external drive, start the computer
without the drive, and on many systems the place where the drive belongs is an
empty folder. The engine listed it, got no error and no files, and told every
other computer that all of it had been deleted.

Two more roads led to the same place. The code that handled a single changed
file had a `catch` with the comment `// Deleted`, so a file that could not be
*read* was deleted too. And a program that saves by taking the old file away
and putting a new one there had 300 milliseconds to do it.

## Two computers in a test

The existing tests ran one engine against a pretend network and a pretend
disk. They were good at asking "does it do what the code says". They could not
ask "do both computers end up with the same files", because there was only ever
one computer.

So the first thing written was a pair: two real engines, each in a process of
its own, over real folders, with the test carrying messages between them. The
test can lose a message, change it, or take one side offline. Seven short
stories, five failures. Four of them were expected. The fifth was this:

1. Both computers have *Letter.txt*.
2. The laptop goes offline. The letter is changed on the desk computer.
3. The laptop comes back.

Afterwards the desk computer had the new letter, and beside it a "conflicted
copy" of the old one, though only one of them had ever been touched. Reading
the merge function explained it, and it was worse than the extra file. The
engine compared what is on the disk with what was last agreed. If those were
the same and the other computer had something else, the other one had to be
newer. Nothing in it could say "that is the version I replaced yesterday". In
other orders of the same messages the old letter simply won, two people's
changes swapped places, and a deleted file came back.

## What a version took the place of

The fix is small to say: every version now names the ones it took the place
of, by their hashes. With that there are four answers instead of a guess. The
other one has the same, a newer one, one I already replaced, or one made apart
from mine. Only the last is a conflict, and then both stay. Every computer
picks the same one for the name, and the other becomes *Letter (from
Laptop).txt*.

Deletions follow the same rule. A deletion names the version it deleted. If
that is not the version here, somebody changed the file meanwhile, and the
change wins.

What was hard is that not every computer will be updated on the same day. An
older Yore does not send those names, and cannot be believed without them. The
simulated old peer in the tests strips them from its messages, and all was
well. Then the pair was run once with the *actual* old engine on one side, out
of a checkout of main, and a change disappeared from the very computer it was
made on: the old one had fetched a file from us before the message about its own older
change arrived, and "it has had ours, so what it sends is newer" was wrong.
The new side now remembers how many changes the other had made when it got the
file, and only believes what came after. When it does not know, both versions
stay, which now and then makes a copy nobody needed. A simulation of an old program is a
simulation of what one remembers about it.

## When in doubt, stop

A file now counts as deleted when it was seen here before, its folder can be
listed, that folder is still the same one, and a second look ten seconds later
says the same. A file that cannot be read is named as a problem.

When the folder is empty, gone or exchanged, or when half of its files (and at
least twenty) vanish at once, the share stops. It leaves the room, so nothing
can be told by accident, and asks: get them back, or delete them everywhere?
If the drive is plugged in again before anybody answers, it goes on by itself.
The same number of deletions coming *from* an older Yore waits here for the
same question, because from there an unplugged drive still looks like a wish.

The first version of that question had a hole that review found. The answer
said "delete" and nothing about what. Between the question and the click more
files could go, or another folder could be mounted, and the click would have
covered those as well. Now an answer belongs to one question, about one folder
and one list of files. If anything more is missing by then, it asks again. For
a folder that may be another one, "delete" is not offered at all.

## What is still open

- Files over 64 MB are not synced. They used to be skipped in silence; now
  they are named.
- Between the last look at a file and the moment the new one takes its name
  there is still an instant in which a change could be overwritten.
- If the folder is exchanged for an older copy of itself with every file
  present, the older files look like changes, and are told as such.
- On macOS, symbolic links and other drives mounted inside the folder are
  followed as before.
- Where a disk gives files no lasting identity, the folder counts as another
  one after each start. Then even a single missing file is asked about.
- The question is in the Sync Status window. Settings does not show it yet.
- An older Yore still has its faults on its own disk.

The lesson worth keeping is about the word "not". *Not there*, *not readable*
and *not mounted* arrive through the same few functions, and a program that
acts on another computer's files has to know which one it was told.
