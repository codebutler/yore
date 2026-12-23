---
title: "Nothing was saved, and nobody said so"
date: 2026-12-23T18:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
pr: https://github.com/codebutler/pc/pull/2982
tags: [files, neighbors, smb, linux, data-loss]
summary: >
  Adding a line to a file on a Windows share emptied it. Copying a picture to
  a neighbor made an empty picture. Moving a file to a share from the Linux
  app removed the original too. Three faults with one cause: a record of a
  form the receiver did not know was taken for a record of nothing.
---

A review of small pictures for neighbors' files turned up something much worse
beside them. Open a text file on a Windows share, add a line, close it: no
error, and the file is empty.

## Three ways to say what a file holds

A file record in Yore can hold its content as text (`body`), as one `blob`, or
as a list of `blobs`, which is what a growing file is saved as so that a long
download does not copy itself at every step. The local disk knows all three.
The Windows share source knew two, and ended like this:

```ts
} else {
  bytes = new Uint8Array(0);
}
```

`openWrite` saves `blobs`. So everything that went through it, which is every
append and every file written from Linux, arrived as that last branch.

The YoreNet source had the mirror image. It sent `body` and nothing else, so a
picture, kept as bytes, arrived without any.

Neither was hard to fix. The better fix is that no source decides any more. One
function, `contentOf`, reads a record in any form and throws for one it does
not know. The Neighbors layer hands every source a `blob` or a `body`, and
refuses a record with neither: an alias, or a file whose bytes nobody fetched.

## Part of a file is not the file

The share's `readAll` stopped at 64 MB, and returned those 64 MB as the file.
With appends mended that would have become a new loss: read 64 MB of a larger
file, add a line, write it back. It now reads in pieces until it has the size
the server states, or fails. After a write the size there is compared with the
size here.

That last check nearly made a fault of its own. On the old dialect of
Windows 98, a file's size came from its folder's listing, and one answer holds
only so many files. In a large folder a file just written would have been
"missing". It is asked for by name now.

## The error that Linux does not pass on

The worst case was `mv`. Between two disks it copies, then removes the
original. In the Linux app a file's bytes are saved when the file is closed,
and Linux does not tell a program about an error at that point. So even with
an honest share, a full one would cost the original: the save fails, the error
goes to a log, and `mv` goes on to remove the source.

What our side does see is the removal. The first version refused every removal
for a minute after a failed save. That was wrong in both directions: it stopped
removals that had nothing to do with it, and moving a large folder can take
longer than a minute between the failed copy and the removal of the original.
Now a file is kept when it has the same size as one that could not be saved,
once. An unrelated file of the same size costs its owner one error message.

This is a stopgap. Linux does pass on the error of a write. When each piece
goes to the share as it is written, a full share fails there, `mv` stops, and
none of this is needed.

## What a neighbor still cannot take

YoreNet sends a file as one text of up to a megabyte, so about 768 KB of bytes.
Text and pictures fit that and arrive whole. A PDF does not: on some disks the
other side would keep the text of the data URL as the file. So it is refused
with a sentence, before anything is made there, until files go in pieces.
From Linux or the Terminal, a refused file can still leave an empty one behind
at the neighbor, because those make a file first and fill it afterwards. The
error is heard and the original stays.

## What to keep

- An `else` that stands for "I do not know this" must not produce a valid
  value. An empty file is a valid file.
- Check forms where everything passes, not in each receiver.
- A cap is an error or a loop. It is never a return value.
- When an error cannot reach the program that needs it, look for the next
  thing that program will do.
