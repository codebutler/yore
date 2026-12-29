---
title: "A move is a copy and a promise"
date: 2026-12-24T05:30:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [wine, files, data-loss, win32]
summary: >
  A Windows program that moved a file off drive Z: could leave an empty file
  behind and delete the original, and the shell's own folder move lost whole
  folders. Every case came from one confusion: "I do not know" was read as
  "there is none".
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

## The second reading

That was four faults, and four fixes. A reviewer then ran the fixed code
against the engine's own file system instead of our small imitation of it, and
found that a folder could still disappear.

Explorer's operations go through `SHFileOperation`, which copies a folder and
then deletes the first one. It adds the new folder to the guest's table and
nowhere else. When the files in it were to be saved, our code asked for the
desktop's name of that folder, found none, and took this for a path that is
not kept on purpose, as C:\WINDOWS is. So it reported success, for every file.
Then came the delete. `C:\data` moved to `Z:\Home\data` was gone from both.

`CreateFile` had a similar hole. `OPEN_ALWAYS` means "open it, or make it if
there is none". The guest is not given every file of its C: folder, as some
are too large. Opening one of the others this way made it, which is to say
emptied it.

Both are the same mistake as the first four. Something was unknown, and the
code had one value for "unknown" and "not there".

## Three rules

The adapter was rewritten around three rules, which stand at its top:

- What the guest does not know is looked up, never taken for free.
- What cannot be looked up is an error, never "there is none".
- Nothing is taken from the desktop, and no success told, before the desktop
  has what takes its place.

A moved file is therefore fetched first, as the desktop has it at that moment
and not as the guest read it an hour ago. If it cannot be written at its new
place, the move fails and the original stays. A folder is listed to its last
corner before the shell may touch it. A file moved while it is open is saved
under its new name.

C:\WINDOWS, C:\TEMP and C:\Program Files exist only while the program runs. The
first version let a file move there and quietly left the original on the
desktop. That held for one file and not for a folder, which went to
C:\Program Files and was gone when the program ended. Now one rule covers every
move: what the desktop has does not go to a place that ends with the program.
The move is refused, which is the honest answer and also the shorter code.

The last of it was about time. A program that has a file open works on its own
copy, and a save writes all of it. If the file had been edited on the desktop in
between, the older copy won. The first change to a file now begins by reading it
again.

That mend had a hole of its own for an hour. A program can also change a file
through a mapped view, which is plain memory, and nothing is called when it does.
Reading the file again threw that work away. The adapter now remembers a digest
of the bytes from when both sides were equal. If the program's bytes have another
one, it changed them, whatever it called or did not call. Until then such changes
had never been saved at all, unless the program wrote to the file in some other
way too.

Below the adapter was one more. A write into the middle of a file reads the
file, changes a part and writes it back. If the read failed, for any reason,
it went on with an empty file. It now does so only if there is no file.

The tests changed too. They used to run over a hand-made copy of the engine's
file system, which did what its author knew about. They now run over the real
one, which is the only reason the folder move shows up in them.

## What is left

`CloseHandle` and `FlushFileBuffers` now say when a file could not be saved.
Few programs ask. So the last try is made when the program ends, and what still
cannot be saved is named in a message to the person at the desk.

The engine's own `MoveFile` was a fault of the same family. It took whatever
had the new name out of the way and answered success, where Windows refuses. A
name nobody knew to be taken was a file nobody knew was lost. The fork now
answers "already exists", and the adapter asks the desktop as well, since the
guest's table may never have heard of the file that is there. `RemoveDirectory`
got the same treatment: it used to remove a folder with files in it, and
uninstallers try every folder they ever made and count on being refused.

The refusal then turned on our own work. A file larger than a megabyte went to
the desktop in pieces, each one saved as it came. On a full disk the first piece
stayed under the file's name, and the next try was refused because the name was
taken, by our own half of a file. The pieces are now put together in memory and
saved in one write, so the name holds the whole old file or the whole new one.

Moving a whole folder with `MoveFile` is still not possible, and a new file on
Z: gets its name in lower case.

The faults had one shape: an operation in two steps, where the second step
destroys something and does not ask how the first one went. It is worth
searching for by that shape, since none of these ever showed an error.
