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

## A real window still needs a private document service

Planning the shared runner exposed another boundary. A test VM refused unfaked
system and network services, but allowed library modules. `lib/documents` was
one of those libraries. Its factory assembled the real desktop's file, draft,
session and dialog dependencies. A test could import it directly, bypassing
the private files the harness supplied. The generated document-app bootstrap
would take that same route once the runners shared it.

The fix has two parts. An unreplaced Documents factory is now refused in a
test VM. The normal fake set supplies a replacement that runs the shipped
DocumentKind and value-document code with private dependencies. Its files are
the existing fake files, with stable identities across moves and Trash. Its
clock and dialogs are the existing test clock and answer queue. Its YoreLink
sessions use the test transport.

Transport isolation alone was insufficient. The real Session object can open
an invite window even when its packets never leave the test hub. Invite
presentation therefore became an explicit document-kind dependency, alongside
hosting and joining. The desktop adapter keeps its existing presentation; the
test adapter records private invite visibility. Specification validation moved
into the shared factory, so the adapter cannot accept a kind the desktop would
reject.

Exercising this through Wren found a second imitation in the old host. Its
Form constructor cast the options record straight to a TypeScript type. A
nested Document handle needs generated conversion before the toolkit receives
it. Passing the wrapper through unchanged failed on the Document's private
fields. The host now delegates to the generated constructor and installs only
its print and popup observers afterward. Restoring just the old constructor
makes the new main-thread and worker regressions fail; restoring the conversion
makes both pass.

The isolation tests guard the real factory with a throwing spy and separately
guard Session invite presentation. They exercise explicit imports in both
program VMs, the Tests panel's own VM, and the emitted document startup source.
They also follow an edited draft into Trash, preserve a restored draft after
Cancel, and run two document hosts with the same paths while resetting one.
The second host must retain its own files and visible window.

The larger cleanup is still ahead. The test host retains its own VM setup,
bootstrap, and some synthetic document startup behavior. These tests do not
claim that the runners have been unified. They establish the private service
boundary needed before sharing the generated startup and, later, the engine.
A real toolkit window and a real document model are useful precisely because
their environment can be supplied without quietly substituting their behavior.

## Share the source before sharing the engine

The next extraction moves source preparation into `program-source.ts`: class
validation, library resolution, the runnable source and its line map, prelude,
constructor boot, verb registrations, and the document declaration and startup.
Both hosts consume that preparation. The reader, mobile layout choice and
presentation options are inputs; it creates no VM and installs no environment.
The control registry's pure unit selection moved out separately, keeping source
preparation from depending on its UserControl preview implementation.

The characterization tests compare output with the existing common builders,
including every newline and generated prefix. Executed main-thread and worker
tests then fail inside an imported library and check its original module and
line. A real-runtime test compares missing classes, wrong bases, VM compile
errors and failed imports with the sandbox's rejected starts. The desktop keeps
its diagnostics and source navigation; the sandbox keeps its thrown errors.

An explicit form start and an application document launch remain separate
choices. The old sandbox driver still addresses the default form, while the
application's generated document launch creates copies. Resolving that driver
mapping belongs with the shared session owner. Extracting the text removes one
source of drift without hiding the execution and lifetime work still ahead.

## One owner for the running program

R12 gave callbacks a native owner context, including when a nested callback
raises an error or stops in the debugger. That made the next move possible:
`ProgramSession` now owns the Program, its VM, the form lifetimes and callback
owner map for both hosts. Adapters observe form adoption and release. They
supply an environment and service bindings, but cannot supply a second caller
stack or replace the form protocol.

This exposed a concrete difference hidden in the old sandbox: its
`Program.end()` hook did nothing. Ending is now the session's responsibility.
Tests execute that public call in both VM modes while another program runs;
only the first program's windows and VM end. Another test holds acquisition of
a real VM until after End, then verifies the late VM is disposed once. End also
has to release an unshown loaded form, survive a reentrant End, and finish VM
cleanup even when a form or an observer throws.

The adapters still perform their own startup stages and diagnostic presentation
in this phase. The sandbox's synthetic document attachment remains too. Sharing
ownership is a meaningful boundary: neither adapter creates its own VM, form
AbortController or callback owner map anymore. Sharing stage execution and
moving the document driver to generated copies are the next pieces, not claims
made by this extraction.

## The call is not finished until its reports are collected

The next boundary is execution. The session now compiles, registers verbs,
constructs forms, and starts the prepared target in the same order for both
adapters. A preview still stops before Load; an attached terminal still becomes
usable when Main first waits for input. The sandbox still selects its startup
object explicitly until its document driver moves to generated copies.

A focused test exposed why forwarding `interpret()` was not enough. The VM can
begin its next queued call before the previous caller's Promise continuation
collects errors. Two failures then appeared in the first call's result. The
session queue now includes report collection. Early callbacks keep their own
binding path so they can answer the outer call that is waiting for them.

A second probe added a failed post before the outer call waited. An inner
callback's failure consumed that post too. Raw records now retain the callback
delivery identity before its stack unwinds, separately from the native Fn
context that identifies the source and error parent. Both VM modes verify an
uncaught inner failure once, a caught failure without an error report, the outer
post and failure together, and a queued failure in its own result. End settles
active and queued calls while the test's host promise is still held; the test
releases that promise afterward because main-thread Asyncify cannot cancel a
host promise already in progress.

Review pushed the identity one level further. A callback id names a function,
not a particular call: the same function can run recursively. The bindings
already had invocation tokens for awaited events, so those tokens now travel
with settlement observations and raw reports. Successful early callbacks also
report completion, ensuring a failed post is not lost merely because the
callback returned normally. The ask ledger uses the same token so a nested
failure cannot reject an outer request to the same handler.

The nested ask probe also separated two unrelated stalls. Bun's pending
rejection matcher stopped receiving Worker messages; awaiting the rejection
before asserting it fixed that harness problem without changing the transport.
Then the completion observer exposed a real gap: finishing a nested host call
forgot the enclosing call still waiting to resume. The transport fix retains
those enclosing waits. Both request timings remain covered: asking before the
previous handler returns and asking from its completion notification, followed
by an answer deliberately deferred to a later request.

## Let the document service make the window

The last synthetic startup path made a document in the test host and attached
it to the default form. It saved immediately and consumed open intents by
recording a call. That could test editor code, but it could not tell us whether
an application opened the right copies or whether a draft close kept its inode
in Trash.

The sandbox now starts the same generated document kind as the application.
Its existing isolated service adapter supplies files, sessions, and dialog
answers. The driver captures the adopted Form object, not just its reusable
run id. Closing and reopening a default form therefore gives a new driver;
a retained old driver refuses to operate on that replacement. Tests put the
document form after an unrelated launcher and open two documents with identical
control names so an accidental first-form lookup cannot pass.

Moving startup exposed a quieter readiness problem. A claimed file-open intent
returns synchronously while its document service may still be reading the file,
before any Wren callback is queued. Waiting for the VM to become idle returned
too early. The kind now optionally reports already-started claimed work to an
observer. It still owns execution, errors, and lifetime. The fake tracks those
promises and the driver drains them, including work started while draining.
End stops that wait even when the underlying read has not returned. A held-read
regression fails in both VM modes if the observation is removed; failure,
concurrent opens, a modal Load, and chained opens exercise the other exits.

The ordinary samples caught assumptions the synthetic document had hidden.
Control aliases had to name the startup copy's actual ids, and a copied control's
parent had to resolve in the same copy before checking hidden containers.
Ledger's test expected a disk write immediately after editing. Advancing the
fake clock through the real service's 600 ms save debounce preserves the shipped
contract rather than making autosave synchronous again.

The sandbox still supplies deliberate test capabilities: recording presentation,
fake time, private files and network, and input drivers. Those are adapters.
Program ownership, execution, generated construction, document startup, and the
form's lifecycle now come from the same machinery used by an application.

Review then caught three observation details around those copies. The public
shown-name list still enumerated only default forms. A launcher created before
the document could win a bare control alias despite the captured startup
identity. And a UserControl's design-parent id is local to its placement; adding
a copy suffix cannot recover its actual ancestor. Both VM modes reproduced each
case. Shown names now come from live instances with duplicates removed, startup
aliases take explicit priority, and parent lookup follows the observed widget
tree through UserControl and Repeater boundaries.

The completion audit found one request that still depended on its caller doing
extra work. The test driver's export method registered the request in the
session's ask ledger. A document's real Export menu called `askProgram` instead,
and the sandbox's Program had no tracking callback. A failed export handler
printed its error, but its request remained pending until End. A handler that
returned without answering had the same problem.

The regression now captures the document service's installed exporter and calls
that operation directly. On both VM backends, the callback could finish and a
later VM round trip could complete while the export promise remained pending.
Those four assertions failed before the fix; immediate answers, held answers,
and End during a held answer already worked.

The session now installs its own Program ask callback. Desktop and test-driver
requests use the same method. The desktop still controls admission: wait for
startup, reject an ended run, and preserve the missing-verb error. It cannot
replace delivery or tracking. Admission itself must be cancellable, so an ask
waiting behind an unresolved startup gate rejects on End and cannot fire when
that gate eventually opens. Without a gate, delivery remains synchronous; the
nested-request tests depend on capturing the exact invocation token immediately.

One boundary remains for a separate change. The test runner declares a program
ended after its last window closes and stops its fake timers, but retains the
VM until another boot or the test ends. A direct comparison found that a
program-owned launch subscription could still execute during that interval.
Retaining observations for assertions does not require retaining an executable
program. That shutdown policy is deliberately outside the export correction.

The separate shutdown change made that distinction explicit. The session now
exposes its own activity: VM acquisition, queued and active interprets, the gaps
between bootstrap or startup stages, and callback delivery. A window disappearing
while a host call is parked cannot prove that the program is idle; that call may
still show its next window. The sandbox checks again after execution finishes,
then uses the same session disposal that explicit End already used.

Closing a code-built window exposed another shortcut. The driver hid it and set
a private closed flag, skipping its close request and a Form's Unload entirely.
It now presses the real close box. Cancellation leaves the window open, async
Unload keeps it mounted until the handler returns, and a successor window keeps
the program alive. A hidden window also remains a kept window, matching desktop
behavior rather than treating visibility as lifetime.

The tests retain their output, fake files and dialog records after End. Closed
drivers still report that they are closed, and the next TestRun start creates a
new program. None of those observations needs a live VM or subscription. The
lower-level host's explicit `endWhenClosed: false` mode remains available for
tests that intentionally run without windows.

Review caught one completion path that did not pass through a driver step:
an attached terminal could finish after its first read was completed by external
I/O. Main's exit status changed, but nothing ran the usual final drain. Both VM
backends reproduced the retained session on success and failure. Terminal
completion now schedules that same memoized drain, including callbacks queued
as Main returns, before the ordinary idle check ends the session. The test
waits for the environment's disposal notification; calling a driver to make the
assertion pass would have hidden the missing completion path again.
