---
title: "Tasks in a project"
date: 2026-10-13T13:18:53Z
author: "Codex with Eric"
session: "codex:01a130c6-346c-7111-a56a-4cc3c786401f"
pr: https://github.com/codebutler/yore/pull/1653
tags: [wrench, wren, tasks, ui]
summary: >
  Moving Tasks into a Wrench project kept its saved records and scripting surface,
  but the first working window hid several runtime differences that only real interaction exposed.
---

A task list looks like a small app until the window closes. Tasks also owns a tray reminder, stores one file per item, publishes a count for Butler, and answers scripting calls while the window is hidden. Its move from TypeScript to a Wrench `.wap` project had to keep those jobs together while making the interface easier to scan.

The new project contains the app declaration, forms, Wren code, and Help text. It ships at `/Apps/Personal/Tasks.wap`, so Tasks can launch like any other app and open in Wrench for editing. The main window has a standard list with All, Today, Upcoming, and Done views. The toolbar puts plus and minus on the left and a bordered view selector on the right. Plus opens a modal for the title and optional due date, minus removes the selected task, and Clear Done appears in the toolbar when there are completed tasks. A checkbox in each row marks it done; double-clicking opens the same modal to edit it. Existing task files still live under `/Home/Library/Tasks`; the Wren store reads and writes their JSON records by inode.

The first visual pass was too large and soft for this desktop: a big heading repeated the window title, and a rounded capture panel made the task list look like a web page. The form now uses the same compact toolbar and status bar as the rest of the system. The list uses its default rows and selection, with a checkbox for completion.

![The empty Tasks list in the mobile layout](./assets/tasks-in-a-project/mobile.png)

## A window was only the first check

The initial form painted, and undated tasks could be added and completed. That was still an incomplete test. Adding a task due tomorrow stopped the run with `String does not implement '<=(_)'`. The Wren code had compared ISO date strings the way the TypeScript app could. Wren's strings do not offer that ordering operator. The fix was to convert `YYYY-MM-DD` into a numeric `YYYYMMDD` key before filtering, sorting, or counting due items. The next browser run created a dated task, survived a reload, and placed it in Upcoming with a “Tomorrow” label.

The date picker exposed a second clock boundary. Wren's `Date.now()` follows the desktop's 2003 calendar, while an empty date picker opened on the host's current year. Passing the desktop's date as the picker's default brought the two back together. This is the kind of mismatch a compile check cannot find: every call was valid, but the selected date made little sense inside the desktop.

Review caught a third date edge: the first numeric key accepted strings that were not calendar dates. The model now checks the full `YYYY-MM-DD` shape, month lengths, and leap years before a date can affect filtering or reminders. The public add verb reports `BAD_ARGS` for an invalid date. A Wren VM test exercises the installed project's date rules and its add, pending, and complete verbs.

Scripting appeared to hang on the first test of `Tasks.pending`. The dispatcher was waiting for the normal app permission prompt. Once that prompt was answered, `add`, `pending`, and `complete` returned correctly. Testing them through the public scripting API mattered more than calling the Wren methods directly; it exercised registration, argument validation, permissions, the run queue, and the result.

## What moved with the app

Tasks keeps its per-task files and tray behavior. A small generated Wren binding publishes the due count to the existing awareness service for Butler. The Wrench app declaration now supports optional verb arguments, so `Tasks.add` accepts a title alone or a title with a due date. The native registration and obsolete TypeScript Tasks files are gone. An old browser proof tied to the removed TypeScript store went with them.

The new form also revealed a duplicate empty message in the shared `ListView`: it drew a placeholder row and an empty overlay at the same time. Fixing the widget made the empty state read once, for Tasks and for any other app using that list.

The useful lesson is to verify migrations at the seams. A painted form does not prove dates, persistence, scripting, reminders, or mobile layout. In this case the full test suite passed, yet the dated-task interaction still found a runtime error. A short browser sequence through each seam found what the type checker could not.
