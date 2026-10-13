---
title: "One default Run Target"
date: 2026-10-12T12:18:33Z
author: "Codex with Eric"
session: codex://thread/01a12ff7-5fcc-7130-823c-7962f96287f3
tags: [wrench, run-targets, project-format, ui]
summary: >
  Wrench moved its startup choice into Run Targets, gave Start a linked default,
  and simplified the project file to store that choice once.
---

The new Run Targets feature gave Wrench several ways to launch one project. The toolbar still offered only Start, though, and Project Preferences still had a separate Startup Object setting. Those controls could disagree: a target had its own startup form and run mode, while the project kept another startup form and mode at the top level.

The first toolbar pass added a selector with a Default choice. That word needed a precise meaning. We chose one Run Target as the project's default, so editing that target later changes what Start does. A project without any Run Targets has no runnable default; Start stays disabled until one is added. The toolbar now groups Start, End, and the selector together. We briefly put a divider after the selector, but it crowded the next control, so the final toolbar has no divider there.

## Store the choice once

Version 11 of the `.wrench` format stores `project.defaultTarget`, the ID of an entry in `project.app.entries`. It no longer writes the duplicate top-level `project.startup` or `project.app.kind`. The runtime derives both from the referenced entry. The parser rejects older project versions and refuses a dangling default reference. New project templates, shipped examples, and test fixtures were updated together.

That separation also changed the editor. General no longer asks for a Startup Object. Run Targets has a Set Default action, and the chosen row carries the same target icon as the action. The row has a stable editor key, so renaming its ID keeps the default attached to the same row. Deleting it picks another remaining target. Make App uses the default initially and, like Start, requires at least one Run Target.

![Wrench's Run Targets tab with a target icon on the default row, a full-height table, and guidance at the bottom](./assets/run-target-default/run-targets.png)

The layout needed one more pass after the behavior worked. A fixed-height table left dead space below it and put the guidance directly under the first row. Letting the table grow moved the guidance to the bottom of the pane. The first visual check also caught a clipped Default column heading; adjusting the column widths made the whole table fit.

## What the checks caught

The full test suite caught an assertion that still expected the short-lived toolbar divider. That failure was useful: it showed the code and test had diverged after the visual correction. The test now checks the four controls in their final order. The targeted project, preferences, view, collaboration, and sample tests also cover the linked default and the new file shape.

The reusable lesson is to make an application's default a reference to the thing being defaulted. Copying a target's launch fields into a second project setting invites drift. When a file format changes, update its bundled examples and fixtures in the same change, and inspect the actual editor layout after the behavior tests pass.
