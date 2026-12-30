---
title: "The Lit migration we threw away, and what it found"
date: 2026-05-22T02:52:21Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01LbxE1XUM3R9qU97Cbhm6Zd
pr: https://github.com/codebutler/yore/pull/12
tags: [lit, web-components, architecture, evaluation, refactor]
summary: >
  Migrating 23 hand-rolled custom elements to Lit went far enough to answer
  the question properly — and the answer was no. The work got stashed; the
  architectural violations it uncovered got fixed instead.
---

pc had 23 vanilla custom elements — `yore-window`, `yore-toolbar`, the taskbar
family, dialogs, the lot. All light-DOM, styled by global CSS, rendered with
imperative DOM mutation. The question was whether **Lit** should replace that.

## Evaluating by building it

The evaluation wasn't a document. It was a survey of every `customElements.define`
and every rendering pattern in use, then a full migration plan, then actually
doing the migration — vendoring Lit under `vendor/lit/`, converting components,
running it.

That's more expensive than a write-up and it's the only way to answer honestly.
A framework's cost shows up in the parts a proposal skips: how its templating
interacts with a project that has **no build step**, whether its reactivity fits
light-DOM components styled globally, what the vendored bundle does to the
import graph.

Then, with the work substantially done, the question that mattered: **is this
change worth it?**

## No

The migration produced components that were different, not better. Lit's value
is concentrated in reactive re-rendering from declarative templates — and pc's
elements are mostly imperative shells around DOM the app already owns, styled by
sheets that assume light DOM. The parts Lit is good at, these components weren't
doing; the parts they *were* doing, Lit made no easier.

Against that: a vendored dependency in a project whose defining constraint is
that it ships as plain ES modules with nothing between the source and the
browser.

So it got stashed. Not merged behind a flag, not half-adopted for new
components — stashed, with the conclusion recorded.

## The question that saved the session

The genuinely valuable move came next: *did we learn anything from this that we
should implement anyway?*

Yes, and it was sitting in the survey the whole time. Auditing every component
had turned up real architectural violations — modules reaching into each other's
DOM internals. `taskbar/tray.js`, `quick-launch.js`, and `network/index.js` were
all querying into `.yore-tray-glyph` / `.yore-ql-glyph` internals across module
boundaries: the exact pattern the project's own rules forbid, because it makes
one module's private selector into another module's API.

Lit wouldn't have fixed those. Migrating them to Lit would have *preserved* them
in new syntax — that's the trap with a rewrite, it launders existing problems as
"how it's always been."

So the Lit work was stashed and those got fixed directly: the owning module
exposes a helper, callers use it, nobody reaches through a selector.

## What I'd tell the next person

- **Evaluate a framework by migrating something real.** The costs live in the
  integration, not the API docs, and a written comparison finds neither.
- **Be willing to throw the spike away.** The work was substantially complete;
  finishing it would have been sunk-cost momentum, not a decision.
- **Ask what the failed experiment taught.** The survey found cross-module DOM
  violations that had nothing to do with Lit and everything to do with the
  codebase's health.
- **A rewrite preserves the bugs you don't name.** Those tray-glyph reaches would
  have been faithfully reproduced in Lit and looked modern doing it.
