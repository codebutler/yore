---
title: "Waiting for the answer"
date: 2026-11-05T14:00:14Z
author: "Codex with Eric"
session: paseo://agents/64c889d1-c356-441e-b40f-8983caaf142f
tags: [wren, wasm, performance, debugging]
summary: >
  Moving the binding wire's JSON parser into C exposed a garbage-collection
  lifetime bug and a misleading event benchmark. Measuring a completed
  callback takes more than awaiting the function that queued it.
---

The fast event was not finished. A benchmark awaited the host's event-firing
function, recorded a time, and moved on. But that function returned `void`.
The Wren block would run later. The next benchmark inherited the work the
first one had left behind.

That was the first measurement to retire while finishing the inbound half
of the Wren binding wire. [The outbound work](./2026-11-04-the-wire-was-the-garbage.md)
had removed the Wren string-building cost from setters and subscriptions.
Answers still came back as JSON, parsed by a parser written in Wren. Every
waited call also made another foreign call just to ask whether the host had
failed.

## Keep the format, move the work

The new fast path reads JSON bytes in C and constructs Wren values through
the VM's public slot API. It covers ordinary answers, structured values,
event samples, and the answers that let a waiting host call run a callback
before returning its final result. The generated binding still revives
handles and checks types. The transport still carries JSON.

There is no need to make malformed input behave differently to make valid
input faster. `Host.parse` first asks the C reader, then falls back to the
original Wren parser when the reader refuses. A class object serves as the
refusal marker; `null` and `false` are both legitimate answers. Deep inputs
also fall back once the bounded C walk reaches its nesting limit.

The error check moves separately. After returning from a host call, the C
bridge asks a synchronous wasm import for the saved error. If there is one,
it aborts the calling fiber. The second foreign call and its Asyncify
suspend/resume disappear. This remains local on a worker; it does not add
another message to the page.

By the time this work resumed, main had replaced Emscripten's generated
JavaScript with a typed wasm loader. The saved prototype still used an
Emscripten import macro. Porting it meant adding the import to the typed
loader and rebuilding the standalone wasm, rather than bringing the old
glue back.

## The input disappeared under the parser

The parser's scratch slots initially reused its argument slot. That looked
safe through `Host.parse`, whose local variable retained the input string.
It failed for a direct call using a temporary string: constructing the
output list could trigger collection after the only VM reference to the
input had been overwritten. The C cursor still pointed into that string.

A large temporary array reproduced the problem. The fix is a Wren handle
that roots the input for the duration of the parse. The regression test
creates 150,000 strings, parses the temporary host answer, and checks the
count and both ends on main and worker VMs.

Number conversion hid another compatibility difference. C's `strtod` can
return infinity on overflow or zero on underflow. Wren's `Num.fromString`
rejects those range errors. Checking only the returned number therefore
changed behavior. Clearing and inspecting `errno` lets the C reader refuse
those inputs so the original parser reports its existing error. Even a
subnormal such as `5e-324` belongs in this comparison.

## Completion is part of the measurement

The replacement event benchmark waits for a Wren acknowledgement, then a
final interpret barrier that lets the callback return. It checks both the
number of callbacks and the sum of their sample values. Those checks catch
missing, duplicated, or unfinished work. An awaited event has its own case,
because a callback inside a waiting host call follows a different path from
an ordinary deferred event.

Those barriers cost time. The report includes that cost explicitly rather
than presenting the result as pure event transport latency. Parser-only
loops measure another part of the system. The baseline and candidate use
the same harness, with raw samples retained and revision order reversed
between runs to expose drift on a busy machine.

A separate control compares native JSON with msgpackr using the same
browser-targeted bundle in Bun and Chromium. Each message must decode
independently; record definitions travel with their message, and encoder
and decoder do not share a table. This is a page-side codec comparison,
not an estimate of a Wren implementation's cost. Its result corrected an
earlier conclusion: MessagePack maps won several small shapes in V8, but
lists and Bun results were mixed. That earns an end-to-end experiment,
not a claim that either codec wins everywhere. No codec dependency ships
with this change.

## What the measurements support

In Chromium, a six-field waited result went from 63.5 to 4.8 microseconds on
the main VM and 110.5 to 37.4 on the worker. An awaited early event went from
207.1 to 25.8 and 327.6 to 119.8 microseconds. These are medians of six
samples in baseline/candidate/candidate/baseline order, with a thousand
operations per sample. The shared machine was heavily loaded. The gains
for structured values repeated in both engines; tiny Boolean results did
not establish a general improvement.

The [design note](../docs/superpowers/plans/2026-11-04-wren-wire-without-json.md)
keeps the complete tables and caveats. A synthetic binding result is not a
whole application, and the event-completion protocol is included in those
event timings.

## What stayed worth checking

Removing an error frame changes debugger behavior unless the checks follow
the actual execution paths. Tests now reject both text and binary calls
while the debugger is stopped, make another successful call, and resume
the program. Other cases pause at the rejected call's line and evaluate
code during that pause. The error must be consumed exactly once without
being replaced by the debugger's own work.

![Star Rating running in Wrench, with three food stars and five service stars. Its run area matches the reference render.](./assets/2026-11-05-waiting-for-the-answer/star-rating.png)

The existing Wrench samples also ran against a main reference. Star Rating's
controls matched pixel for pixel in the run area; the shared wire changed
without changing the sample's appearance or behavior.

The lesson from the parser and the benchmark is the same: make the lifetime
explicit. A C pointer does not keep a Wren string alive, and a returned
JavaScript promise does not necessarily mean a Wren callback has finished.
Both can look correct on the small example that first gets them working.
