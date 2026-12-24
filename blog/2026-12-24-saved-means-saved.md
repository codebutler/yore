---
title: "Saved means saved"
date: 2026-12-24T11:50:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [appletalk, smb, machines, files, reliability]
summary: >
  An old Mac could save a letter to the shared folder, be switched off, and the
  letter was gone. The file server waited for a close that never came, and then
  tidied the letter away as half a copy.
---

A Mac with System 7.5 opens a text from the shared folder in SimpleText, changes
it and chooses File ▸ Save. The window stays open, as windows do. Forty seconds
later the file here still has the old text. Then the Mac is switched off, and the
new text is nowhere: not in the file, not in the history, not in the Trash, not
in a log.

## Two careful decisions

Nothing had failed. Two decisions, each sensible alone, had met.

The first: the server keeps what a Mac writes in memory, and stores the file as a
whole when the Mac closes it. So nobody here ever sees half a file. But SimpleText
doesn't close a document when it saves it.

The second: when the server stops, the engine closes everything the Macs left
open, and those bytes were thrown away on purpose. A Finder copy cut off in the
middle would otherwise leave half a program in the folder that looks like a whole
one. There were tests for that, and a comment that explained it well.

Switching off the last Mac stops the server. So the tidying meant for half a copy
was applied to a finished letter. From the server's side the two look the same: a
file, open, with bytes that aren't stored.

The server for Windows guests had the same two decisions, and the same fault.

## What a server can know

It can't know whether the writing is finished. It can know whether it has stopped.

So now a file is stored once nothing more came for two seconds, and every ten
seconds while the writing goes on. What isn't stored when the connection ends is
stored then. Nothing that arrived is thrown away.

That gives up the promise that nobody sees half a file, so something has to stand
in its place:

- What the file held before is kept first, as a version in its history. Where
  there is no history, the new bytes go into "Letter (incomplete)" beside it, and
  the old letter stays until the Mac closes the file.
- A file that was emptied and not written to since is left alone. Programs empty
  a file just before they write it anew, and a Mac switched off between the two
  would leave nothing at all.
- If a file was still being written when the connection went, a notice names it:
  "Letter" may be incomplete. If it had been still for two seconds, there is no
  notice. Otherwise everybody who switches off a Mac with a document open would be
  warned about a letter that is fine.

And if the disk is full, the Mac's next write fails, so its program says so. The
bytes stay in memory and are tried again.

## The flush that isn't

A Mac program can ask for its bytes to be put on the disk, and that would be a
better moment than two seconds of silence. The engine answers that request
itself: it holds nothing back, so there is nothing to flush. That was true of the
engine and not of the program around it. It has no way to pass the request on, so
that is now an issue in its repository. Windows' own flush did reach us, and did
nothing. It stores now.

## A file that lies in reach

The first version knew the file beside the letter by its id, and nothing else. But
it lies in the user's folder, for hours if the Mac keeps the letter open. Someone
moves it to Documents, or corrects a line in it, and at the Mac's close the server
would have deleted it there. A review found that before anybody did. Now the
server touches it only where it was made and as it was last written, and
otherwise it belongs to the user.

## On a real disk

On Yore's Linux desktop the same server writes real files itself, and not through
the part of Yore that keeps their older versions. So there the old letter is copied into a hidden
folder beside it, and deleted once the Mac has closed the new one. If the Mac never
does, the copy goes in the Trash. What a Mac deletes goes there too: it used to be
gone at once, and deleting the old file is how many programs save.

The first version of that lost letters as well, in two ways that a review found by
reading. A Mac file has two forks, and here they are two files. One copy was made of
both, so a save of the styles replaced the copy of the last good text with a half
written one. Each fork has its own copy now. And a file that a program had emptied
and closed counted as finished, so its old contents were deleted a moment before the
program would have written the new ones. Closed is not the same as whole.

## The day after

The next morning the Mac is switched on again, and the letter can't be saved. The
rule for a shared folder is that machines may add files and change nothing, and
the server knew which files were a Mac's own only while it ran. So everything
saved yesterday was the user's today.

The old contents are kept now, so the rule could give a little: a machine may save
again to a file that a machine made. The question was how to know. Every record
has a `creator`, but that is only a label, and it stays on the file when the user
opens it here and rewrites it. "Made by a Mac" is not the same as "still the
Mac's".

The server now writes a mark with the bytes: the record's id, and a digest of what
the machine had in the file. Nobody has to remove it. A copy has another id, and
a file the user has changed has another digest, so in both cases the mark no
longer fits. No program in Yore that writes files has to know that it exists.

If the old text can't be kept, the Mac is refused before the first byte. That
includes files over 10 MB: the history has room for 20, so the second save would
push out the first. Deleting and renaming stay as they were.

Review found what the first version of this got wrong. A save that passed 10 MB
after a pause was refused in the middle, and the first half stood in place of the
old file. Now an older file changes only when the writing pauses or ends, and a
save that gets too long takes itself back. The other fault was a success that
wasn't one: when the user changed the file while the Mac was writing, the Mac's
last bytes were dropped at the close. They go into a file beside it now, and the
close fails. And a restored version used to bring the machine's mark back with
it, so the Mac could write over what the user had just restored.

## One disk that says nothing

All shared folders stood in one queue. That kept two saves from getting in each
other's way, and it meant that a network disk whose server had gone held up the
saves to every other disk. Behind a limit of 20 seconds, but one call after the
other.

A queue for each folder was the easy part. The hard part is the call that was
given up. A write that hangs in the kernel can't be called back: the machine hears
that its save failed, saves again, and minutes later the disk wakes up and takes
both, in whatever order. So a folder goes on only when the old call has really
ended. Until then its machines get errors, which is unpleasant and true.

The limit had a fault of its own, and review found it: at the end of the server a
large file on a slow stick got the same 20 seconds as a dead disk, and everything
behind it was dropped. Storing has a minute now, counted anew after each file. And
whoever was waiting for a close on the dead disk when the server stopped is told
that the file was not saved.

The server for other computers keeps nothing in memory, so it needed no queue. It
had another shortage: each hanging call keeps one of 64 threads, and one folder
could have all of them. Now a folder has eight.

A minute for a slow disk is right for the file and wrong for whoever has just quit
Machines: the windows are gone, the program is still there, and nothing says why.
So after five seconds a small window names the file, with one button: Quit Without
Saving. The app closed itself with its last window, before anybody could have been
told anything, so it now stays from the first old Mac until the last file is
stored. Escape doesn't press that button, because it would lose the file.

## What stays open

- A long copy is stored whole every ten seconds, up to 64 MB each time.
- If a machine hangs in the middle of a copy and the server runs on, the part it
  sent is stored after two seconds of silence, and nobody is told.
- How ClarisWorks and Word save was read up, not measured: they write a second
  file, delete the first and rename. There is a test of that shape. On Linux each
  such save leaves the old file in the Trash for now.

## What to keep

- Holding data back until a "final" event is a bet that the event comes. Write
  down who sends it, and look for a program that doesn't.
- A cleanup that deletes on a guess should be sure of the guess. This one was
  tested, for the case it had been written for.
