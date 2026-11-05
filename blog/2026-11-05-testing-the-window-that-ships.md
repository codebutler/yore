---
title: "Testing the window that ships"
date: 2026-11-05T14:12:10Z
author: "Astra with Eric"
session: "Paseo workspace 25nhaapq, astra-wren-runtime-tests"
tags: [wren, testing, lifecycle]
summary: >
  The headless program host ran real Wren and real controls, but replaced a
  form's window with visibility flags. Moving those forms into the existing
  sandbox makes lifecycle tests observe the window the toolkit actually owns.
---

A test can run the real language and still miss the real application.

Wrench's headless program host compiled projects with the shipped prelude,
ran the Wren VM, and dispatched calls through generated bindings. Its controls
were real toolkit widgets. Yet the window around a designed form was a
substitute. `present()` added an id to a visibility set. `conceal()` removed it.
The controls moved out of their Form into a separately mounted Box.

That arrangement made headless tests convenient. It also meant a passing test
could say little about window ownership, input ancestry, or the exact point
when a closing form stopped being visible. The production Form and the test
Form could disagree without either test knowing.

The useful infrastructure was already there. Code-built windows used a sandbox
with a recording renderer. The real-runtime document tests went further: they
ran `startRun` on a recorded desktop with the actual file system and document
services. There was no reason to invent another host.

## Keep the controls where they were built

Designed forms now present into the same sandbox as code-built windows. The
host indexes the controls inside their actual Form and sends input through
that form's renderer. Visibility and loaded state come from the Form itself.
Print and popup requests still have recording probes; window lifecycle methods
are inherited unchanged.

The first edit exposed a small bookkeeping trap. The control maps refresh their
index when read. Making that refresh unconditional caused a refresh to read
itself recursively. The replacement keeps the existing invalidation boundaries:
refresh after program execution, and mark the index current before walking it.
Observation should not become another mutable model of the program.

A related ownership change gives an adopted form an explicit lifetime before
its first presentation. Showing a secondary form from the main form's event
must not accidentally make it die with the main form. A dialog's asking window
and its lifetime are separate facts. The shared window lifetime helper records
the latter without changing the former.

## Ask about transitions, not elapsed time

The async Unload regression used a short sleep inside Wren. That demonstrated
an asynchronous handler but offered little evidence about the window while
the handler was suspended.

The revised test parks in an explicit host gate. Before releasing it, the test
checks that the form reports closing, remains loaded, and still has a mounted,
visible window. After releasing it, the test checks the printed order and the
disposed window. Wait and block notifications are retained in assertion messages.
A failure can show which handoff happened, instead of inviting a longer sleep.

This is stronger synchronization, not proof that a previously reported
intermittent failure had one particular cause. The original failure did not
reproduce in the initial focused run.

The TypeScript audit had a different answer. JavaScript does not implicitly
retain the synchronous Load context across `await`. A later call to the same
form's `load()` or `show()` joins the pending Load. Awaiting that call inside
the handler creates a cycle. The test now demonstrates the safe ordering:
finish the handler, then await the joined operation. No global loading flag
was introduced that would let an unrelated caller skip an unfinished Load.

## Make the document assertions harder to fool

The existing document suite already covered the requested behaviors. The gaps
were in what some assertions could prove. Finding any file named Draft in Trash
was weaker than following the exact edited draft's inode and reading its saved
contents. Checking a document flag was weaker than also inspecting the peer's
actual frame for an unwanted file-proxy icon.

A new initialization case changes the document during Load. Its value must
change without marking it as a user edit, and closing that untouched draft must
remove it silently. Together, these checks distinguish loading, editing,
cancelling a close, and accepting deletion.

The larger cleanup is still ahead. The test host retains its own VM setup,
bootstrap, and test services. Unifying those with the production runner needs
a shared engine that accepts an environment and service bindings without
binding every test to the desktop's global app registry. This step makes the
window real first, so the next extraction has less imitation to preserve.
