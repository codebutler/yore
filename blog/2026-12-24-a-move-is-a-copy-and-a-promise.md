---
title: "A move is a copy and a promise"
date: 2026-12-24T05:30:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [wine, files, data-loss, win32]
summary: >
  A Windows program that moved a file off drive Z: could leave an empty file
  behind and delete the original. The cause was a placeholder that looked like
  a file, a failed write that nobody reported, and an emulator that never said
  no.
---

The search began somewhere else: at thumbnails for the files of a neighbor on
YoreNet. To draw a picture from a piece of a file, one has to know what a
short answer means, and several of our readers did not. A read that failed gave
no bytes, and no bytes is how a file ends. Under a guest's `mv`, which copies
and then deletes, that is a lost file.

With that pattern in mind, the Wine app was worth a look. Nothing had been
reported there. Reading was enough.

## The file that was only a name

A Windows program sees two drives. C: is the program's folder, read in full
when it starts. Z: is the user's files, read when they are needed: listing a
folder puts each file into the guest's file table with its name and no bytes,
and opening it fetches the bytes.

`CreateFile` fetched them. `MoveFile` and `CopyFile` did not. A program that
showed `Photo.bmp` in its Open dialog and then moved it to C: moved the
placeholder. The desktop got an empty `photo.bmp`, and then, since the move had
"worked", the real one was removed.

Three more were next to it:

- A write that failed was logged and forgotten. The guest was told the copy
  was there, and the original went.
- `DeleteFile` on the path of a folder failed in the guest and was carried out
  on the desktop, where deleting a folder takes its contents.
- A name that was free in the guest's table could be taken on the desktop, by
  a file saved there a minute earlier. `CREATE_NEW` means "only if there is
  none", and it wrote over it.

## The emulator that never said no

Half of this belonged further down. `MoveFile` in the engine replaced whatever
had the new name; Windows refuses with error 183, and `MoveFileEx` has a flag
for programs that want the other thing. `RemoveDirectory` removed directories
with files in them. Windows refuses that too, and uninstallers are written
around the refusal: they try every folder they made and expect the ones with
your saved games to stay.

Both are fixed in the engine's own repository, for every host.

## Order, mostly

The rule on the desktop's side is now short. Nothing is taken away until what
replaces it is written, and a file that cannot be read or written says so. A
moved file is fetched first, as the desktop has it at that moment and not as
the guest read it an hour ago. If it cannot be written at its new place the
move fails and the original stays. A folder is asked what is in it before it
goes.

One case looks odd on purpose. C:\WINDOWS and C:\TEMP exist only while the
program runs. A file moved there from Z: is moved as far as the program can
tell, and still on the desktop afterwards. A leftover file is a nuisance; the
other choice was a file that disappears with the window.

## What is left

A program that copies a file by hand, with `ReadFile` and `WriteFile`, learns
of a failed write only if it checks `CloseHandle`, and few do. The write is
now tried again when the program ends, which helps with a passing fault and
not with a full disk. Moving a whole folder with `MoveFile` is still refused.
And a new file on Z: gets its name in lower case.

The faults had one shape: an operation in two steps, where the second step
destroys something and does not ask how the first one went. It is worth
searching for by that shape, since none of these ever showed an error.
