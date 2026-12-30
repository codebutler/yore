---
title: "A rename took the program"
date: 2026-12-24T09:49:25Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/yore/pull/3088
tags: [executor, files, storage, reliability]
summary: >
  A Mac program that renamed a file could empty its resource fork, and with a
  full disk the emulator deleted an original whose copy had failed. Both could be
  mended in the page, without a new engine.
---

A classic Mac file has two halves: its data, and a resource fork with everything
else. For a program of that time the fork is the program. Yore keeps both on one
record, and shows the emulator the fork as a second file in a hidden folder.

So when a Mac program renames a file, the emulator renames two things: the file,
and then its fork. The first rename moves the record, fork and all. The second
one arrived at a few lines that emptied the old name's fork first and read it
afterwards. They read nothing, and stored that nothing at the new name. Above
them stood a comment from July: this doesn't happen in practice, since programs
rename files and not forks. The emulator does it on their behalf.

It does not hit the usual way to save, where a program writes a new file, deletes
the old one and renames the new one: files made inside the emulator keep their
fork in an ordinary file beside them. It hits what came from outside, out of an
archive or a disk image, the moment a Mac program renames it or moves it to
another folder. The version history still has the fork.

A review found it, while reading a fix for something else. That fix was for a
full disk.

## The copy that did not fit

A text file dropped in from outside has neither a type nor a fork. When a Mac program gives it one, Executor makes the
file anew: it moves the original to a temporary name, writes a copy that has
room for the extras, and deletes the original.

The copying was done by a function that printed a failed write and returned as
if nothing had happened. So with a full disk the order of events was: rename the
letter, write an empty file in its place, delete the letter. In the browser that
delete is the thorough kind, which takes the version history along.

This too was found by reading, while making the native Linux version say when a
save did not fit. Nobody has reported either of the two, and I have not seen them
happen in a browser. It needs full
storage and a file of the right kind on the same afternoon. The fix in the engine
is under way, but the browser's engine is a large build that waits for other
things. The page around it is not.

## What the page knows

The engine doesn't know that its write failed. The page does, since every write
goes through it, one at a time, and is answered only when the storage has
answered. So the rule could be simple: once a write has failed, whichever one,
nothing the Mac deletes is deleted. It goes to the Trash.

Simple rules have edges, and most of the work was there.

**One kind of write answered early.** Types and resource forks are gathered for a
third of a second before they are stored, so that a program writing a fork in
forty pieces makes one version and not forty. Their failure came after the
answer, possibly after the delete. Now a delete or a rename first stores what is
waiting.

**Replacing is deleting too.** A careful program saves into a new file and renames
it over the old one. When the new file is the one that did not fit, the rename
finishes the job. The file that is about to be replaced now goes to the Trash
first.

**The Trash needs room as well.** Only a few bytes, but full is full. When the
move fails the delete is refused and the file stays. The move itself had a gap:
the item went into the Trash first and was then told where it came from, and if
the second step failed it lay there with no way back. Now it goes back at once.

**A file has to be found again.** At the time of the delete the letter is called
`a1b2-c3d4-e5f6-0718`. That is a poor thing to find in the Trash. The page
remembers what the file was called before the engine renamed it, and the Trash
gets it under that name, with that place to go back to. The engine's cut-off copy
holds the name by then, so putting the letter back sets it beside the copy.

**And not only in the Trash.** If the Trash refuses, or the tab is closed in the
middle, the letter stays in its folder as `a1b2-c3d4-e5f6-0718`. So the page writes
the pair of names down before the rename, where a closed tab doesn't take it
along. When the Mac is off, or before the next one starts, the letter gets its
name back, or becomes "Letter (2)" if the copy has it. The note also holds the
file's id: somebody may really call a file `a1b2-c3d4-e5f6-0718`.

**A failed read is a failed copy.** What the engine could not read, it copies as
whatever was in its memory.

## Giving up is a question

A type or fork that could not be stored used to be one line in the console, and
then it was dropped. Now it is held, moves along when its file is renamed, and is
tried again every few seconds. If it still doesn't fit when the program has
ended, a dialog names the file and offers to try again. There is one notice while
the program runs, not one for every write.

The program itself still believes that its save went well. That lie is told
inside the engine, and only the engine can stop telling it.

## What I would look for next time

- "This doesn't happen in practice" is a claim about the caller. It takes a
  minute to read the caller.
- Search for the place where something is deleted and ask what it believes. This
  one believed in the line above it.
- An answer given before the work is done is a promise. Whatever can't be taken
  back has to wait until the promises are kept.
- "Move to the Trash" was two writes. Anything that is a safety net has to be
  safe at its own halfway point.
