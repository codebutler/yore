---
title: "Forty-one red tests"
date: 2026-12-24T15:41:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [testing, ci, git, files, linux]
summary: >
  Many finished branches met in one pull request, and 41 tests failed. Most were
  stand-ins that had fallen behind the code. The rest were faults that nobody had
  seen by reading. After that, the check itself had to change.
---

An old Mac program saves a letter. It sets two things on the file, one right after
the other: that this is a text, and what is in its resource fork. The second arrives,
the first is gone, and the letter has forgotten what it is.

Each of the two did the right thing. It read the file's record, changed one field
and wrote the record back. They did it at the same time. Read by itself, the function
looks fine. A red test found it, on the first day that the test ran anywhere.

It ran that late because the tests of this project don't run on the Mac where the
work is done. A dozen agents share that Mac, each on small branches for Yore on Linux.
The tests run on GitHub, when several branches have been joined into one pull request.

## Whose is it?

This one came back with 41 failed tests in eighteen files. The first thing to do with
them was not to mend any. It was a list: the test, the line in the log, and who had
last worked on what it tests. With it went one question, to be answered before
anything is changed. Is the test wrong, or the code?

Most of the time it was the test, and nearly always in the same way. A stand-in had
fallen behind:

- Files had learned to ask which disks can be ejected. The pretend file system in its
  tests had never heard of ejecting. Seven tests, one missing function.
- Sync had learned to give a file its name back after a crash. The pretend list of
  files had no such thing. Eight tests.
- The pretend keyring saved the very same bytes twice. The real one puts the time into
  each save, and by that difference the desktop knows that the save went well.

A stand-in is a copy of what somebody once knew about the real thing. Nothing tells
it when the real thing changes, and nobody who changes the real thing thinks of it.

## The ones that were right

It would have been easy to go on like that. After enough stale stand-ins, every red
test looks like one. These were not:

- The file that lost its type, above. The change now happens in one step.
- A link that is copied beside itself got a new target, spelled out from the top of the
  disk. That leads to the right place until somebody moves the folder.
- When the system's Trash takes the wrong item, because another program has just
  exchanged the two, Yore gives it back. But it did so in the name of the program that
  had asked, and that program may not look into the Trash. So the item stayed there.
- A program that had asked for one of its windows in vain, and was then clicked in the
  taskbar, came forward with the window it had wanted earlier.

None of these is large. All of them are the kind that a reader nods at, because each
line is right and the fault lies between two of them.

## Too many checks

Types and lint did run on the Mac, for each branch by itself. By now that was the
larger problem. The load stood at 57, with sixteen gigabytes in swap, and fourteen
checks waited in a queue, each of them ten to twenty minutes long. The checks no longer
watched the work. They were what the computer did.

So single branches lost their check. What was left for each was the formatter and a
second pair of eyes. Everything else happens once, where they come together.

That is far cheaper, and it moves every surprise to the same afternoon. The first
joint check gave a short list of errors, and it looked like good news. But the check
begins with some forty small rules about the shape of the code, and it ended at the
first one that was broken. The compilers behind it had never started. It goes through to
the end now, whatever it meets on the way.

The second surprise was a line that wasn't there. Where two branches change the same
lines, git says so, and somebody settles it. Two of them had each written their own way
to refuse a bad file name; that took a minute. But one branch had moved a table to
another module, and the module that opens sheets did not import it from there. No text
conflicts with a missing import. The formatter was content, and the reader too. In the
browser, every dialog that belongs to a window failed: `sheetSlots is not defined`.

A compiler says that at once. This branch was the first of the new kind, and nobody had
asked one.

## What to keep

- **Sort red tests by owner before mending any,** and have each owner say first which
  of the two is wrong. "The stand-in is old" is right so often that it needs a reason
  each time.
- **Look at what a check did not get to.** A run that stops early has a short list of
  errors too.
- **Reading finds what is thought wrongly. It doesn't find what isn't there.** One check
  for many branches is a good trade, as long as somebody opens the thing in between.
- **When a function gets a new question to ask, look for whoever pretends to answer.**
  No search for its callers finds the stand-ins.
