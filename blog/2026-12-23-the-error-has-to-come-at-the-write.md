---
title: "The error has to come at the write"
date: 2026-12-23T22:30:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/yore/pull/2994
tags: [files, neighbors, smb, appletalk, linux]
summary: >
  A PDF could not be sent to a neighbor, a full share could empty the file it
  was asked to replace, and `mv` could not hear that a copy was lost. Sending
  files in pieces, and swapping whole ones in, mends all three.
---

The last round of fixes left a list. A file sent to a YoreNet neighbor had to
be text or a picture, and under about 768 KB. A Windows share that ran out of
room while a file was being replaced had already emptied the old one. And
Linux's `mv` removed the original of a file whose copy never arrived, because
Linux throws away the errors of `close`, which is when files were saved.

These look like three jobs. They were one: a file was handled as a single
value, handed over at the end.

## A writer that can fail in the middle

There is now one small contract for a file on another computer. `write` a
piece and it is kept there, or it throws. `finish` when it is all there. `drop`
to leave no trace. The growing file of `openWrite` sits on top, and so does
`copy`, which reads a piece on one side and writes it on the other. Nothing
holds the whole file.

With that, `mv` needs no kernel patch. The write itself fails, and Linux does
pass that on.

The rule from last time, that a file is kept if a copy of the same size was
lost, is still there but has little to do. Some servers store a file only when
it is closed; Yore's own share server is one. When it does hold up a removal,
the desktop now says why. The guest only sees "Input/output error".

## Not in its place until it is whole

A file that replaces another is written beside it, under a passing name, and
then renamed over it. SMB2 can do that in one step. SMB1 and the classic Mac
cannot rename onto a file that is there, so the old one steps aside first, and
is put back if the new one does not make it.

That leaves one bad moment. If the laptop's lid closes between the two renames,
there is no file at the place at all, only the old one under another name. The
first name was `~yore-1a2b3c4d.tmp`, which tells nobody anything, and looks like
something to delete. It is "Letter (old copy).txt" now. Yore also notes what it
is about to do, and at the next visit to that disk it finishes the job.

The first version of that visit had it backwards. It put the old file back and
removed the new one. But the new one is checked before the swap begins, so by
then it was whole, and if somebody had tidied away the old copy in the meantime
it was the only one. Now the note says that the new file is whole. It gets its
place, the old copy stays under its name, and if there is only one of the two
left, that one gets the name. Clean-up only ever removes a part of a file.

New files go the same way. A writer that gave up used to remove whatever had
the name by then, which could be somebody else's file. It now removes only the
one it made, under the name it made it with.

Some folders are drop boxes: you may put a file in and never rename it. Making
every file beside its place shut those out. So the first thing sent is an empty
file and a rename. If that is refused, the file is written at its place after
all. Asking at the start matters, because a refusal at the end is one more
error that Linux would not pass on.

The Mac had more to lose than bytes. A classic file has a resource fork, a type
and creator, and a date, and other programs point to it by number. The old
writer changed the file in place and kept all of that without trying. A new
file has none of it, so the fork, the codes and the date are copied over before
the swap. The number cannot be: the Mac hands those out. Yore remembers that
the new number is the old file, so an open window still follows it.

## The other side takes pieces too

A neighbor receiving a file makes room for it before the first piece, keeps
what has come in a folder of its own, and exchanges it for the empty file at
the end. The empty file is there from the start, because Linux makes a file
first and fills it afterwards. Only that very file is taken away, and only
while it is still empty: somebody at that computer may have opened it in the
meantime.

Taking files of up to 1 GB is an offer to everybody who can see the computer,
and that is more than anyone meant to offer. So somebody this computer does not
know keeps the old limit of 1 MB, and all of them together get 100 MB. There is
one room for all, because a name costs nothing and neither does a new key: a
limit for each would be no limit. What counts is the files that are still there.
To be known takes a proven key, either the owner's own or one on the Buddy List.

An older Yore does not know any of this. It gets text and pictures as before,
and for the rest a sentence that says why not.

## Whose size

A copy asks for room first. The first version asked with the size from the
file's listing and then poured whatever the opened file gave, which on a
neighbor is a different answer to a different question. The size that counts
now is the one stated by the file that was opened. If it is not the size in the
listing, the file has changed and the copy is refused. More bytes than stated
are never taken, and fewer are an error rather than a short file.

## Found on the way

There is a second door to a neighbor's files, for a Linux machine that mounts
them directly. It sent whatever was written as text, so a picture became a file
of replacement characters, and no error. It takes text and refuses the rest,
at the write.

## What is still open

- Replacing a file on a Windows share keeps neither its permissions nor its
  creation date. It also needs the right to rename there, where writing in place
  did not.
- A Linux guest that adds a line to a large file on another computer fetches
  the file first.
- That second door still sends a file whole, when it is closed.
- All of this ran against servers in the tests, and between two browsers on
  one machine. No real Windows machine or Mac has been asked yet.

## What to keep

- An error is worth as much as the moment it comes. One that arrives after the
  program stopped listening is a log line.
- Never empty the old before the new is there.
- Clean-up may remove what is broken. What is whole gets a name, even an
  awkward one.
- Before replacing "change it in place" with "make a new one and swap", list
  what the old one had besides its content.
