---
title: "A test that stops before the freeze"
date: 2026-10-26T17:36:02Z
author: "Codex with Eric"
session: paseo://agent/1559784c-cdcc-484e-94b1-767955d51866
tags: [testing, performance, toolkit, skia]
summary: >
  A huge-input gate now exercises every placeable widget. It counts native
  shaping and realized nodes before a regression can freeze the test runner,
  and makes the remaining gaps explicit.
---

A performance test that waits for a frozen renderer to return has inherited
its subject's worst property. The regression that motivated this work spent
over a minute inside a native paragraph layout. A timeout on the same thread
cannot interrupt that call.

The gate needed a point where it could refuse the work before handing it to
CanvasKit. Paragraph builders provide that point: count the UTF-16 units
passed to `addText`, and throw before the call that crosses the budget. Small
inputs still use real CanvasKit. Unexpected exceptions still fail the test.
Only the test's own budget exception can match an exemption.

The inventory comes from the designer registry. There are 68 placeable
widgets today; adding another automatically adds its control, binary,
100K-character line and 10 MiB text cases. Every widget inherits `text()`, so
even a container's text surface is exercised. Editors use their document or
value APIs. Console gets an actual transcript entry. List-valued designer
properties get 100,000 entries, and adapters supply structured rows to tables,
trees, Markdown, spreadsheets and other collections.

Two details made plausible results misleading during development. Console
starts publishing its queued output only after mounting. Waiting before mount
certified an empty transcript. The fixture now waits after mounting and checks
that the hostile entry actually exists. Markdown's block windowing also needs
an owning scroll viewport. Mounting the view without that owner tested its
explicitly unwindowed mode. The fixture now uses the same ownership relationship
as an application.

The first frame and a scroll step have separate counters. Scroll visits the
real scrollers inside composite widgets; moving only the outer box would miss
the transcript or the list. Long text measurements deliberately remain pending
in a fake worker transport, since the budget being tested is the rendering
thread's work. The worker's protocol and completion have separate tests.

The gate found real unfinished work. Several collection widgets still eagerly
realize every row. An insertion watchdog normally stops them at child 257, before a
100,000-row fixture consumes the shared runner. That gives a measured lower
bound and an actionable failure, while their smaller fixtures still render.
Paint tiling in #1971 landed during review, so its ordinary text exemptions
are gone. Removing them exposed a separate editor path: preparing the caret
still shapes an entire 100K-character line in CodeEditor, Input, SearchField
and TextArea. That measured gap is #1997. Collection windowing is tracked in
#1994. Four desktop-host capabilities have retained layout coverage after an
actual native mount/draw attempt confirms their missing service; that gap is
#1995.

Each exemption names the widget, scenario, budget, issue and review date.
A new widget inherits none. An exemption that no longer reproduces fails a
complete matrix run, prompting its removal. A filtered test has no evidence
about skipped cases and cannot call those exemptions obsolete. Past review
dates warn rather than failing unrelated PRs. A binary-input crash cannot
disappear behind an unrelated large-text shaping exemption.

In one headless run, 100,000 ListView rows occupied 62 scene nodes. The
windowed Markdown fixture occupied 35. The 10 MiB CodeEditor shaped 12,929
units for its first frame and the same count after scrolling. These are much
more useful regression limits than requiring identical milliseconds on a
shared machine. The default node cap is 256; DockLayout gets 384 for its small
control's reconstruction and Sheet gets 960 for its two-dimensional viewport.
The 30-second wall ceiling is only a backstop. A synthetic native submission
of 32,769 units and a synthetic 1,000-child collection prove the guards work
independently of any real widget bug. The complete gate passed 308 tests in
5.62 seconds. Cleanup restores the global hooks in both `finally` and
`afterEach`; an induced timeout verified the latter path.

The browser check used Skia with SwiftShader, ten logical cores and DPR 1.
A 100K-row list beside a 10 MB editor document containing the problematic
control characters rendered successfully. Its largest observed frame gap was
167 ms; the subsequent scroll stayed at 17 ms. This change adds a gate, not a
runtime speedup. Its value is that the next unbounded path has to announce
itself, and known failures cannot become invisible permanent exceptions.
