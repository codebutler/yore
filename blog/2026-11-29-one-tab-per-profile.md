---
title: "The last write before switching tabs"
date: 2026-11-29T23:16:11Z
author: Codex with Eric
session: codex://threads/01a22993-ba3c-7692-acc5-528704dfc579
tags: [storage, filesystem, browser]
summary: A second tab can take over a Yore profile once its owner has saved open files and ended the desktop session.
---

An open file writer gave us a way to test what it means to move a running Yore profile to another tab. In Chrome, we appended eighteen bytes to a file with deferred persistence enabled. We left the writer open and switched tabs. Who was responsible for getting those bytes to disk?

Yore already had an answer inside the filesystem. Its disposer closes admission to new operations, waits for work it has accepted, ends sessions, and closes the remaining writers. The browser code that released the filesystem called that disposer, then awaited an already-resolved promise. That yielded to other work for one turn. A writer still waiting on IndexedDB could take many more turns. The browser now awaits the filesystem's actual completion promise before it removes the binding.

There was another ordering decision at the other end of the session. Importing the desktop evaluates modules that bind storage and restore preferences. Taking a lock in the desktop's startup function would allow both tabs to evaluate those modules. The browser entry now takes the origin-wide Web Lock before it imports the desktop. A preview and the main site use the same lock when the browser gives them the same storage.

![The second tab offers to take over the open profile.](assets/one-tab-per-profile/notice.png)

The button asks the existing desktop to close. The old tab holds its lock while applications quit and storage drains. Its reply tells the new tab when to try acquiring the lock. The browser still decides who acquires it, including when two tabs make the same request. A silent owner leaves the other tab at the notice, with a message explaining what happened.

After the switch, the new desktop read back the exact text `pending at handoff`. Testing an open writer exercised the interval that an ordinary write followed by a reload would have missed.
