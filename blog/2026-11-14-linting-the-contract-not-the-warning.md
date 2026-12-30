---
title: "Linting the contract, not the warning"
date: 2026-11-15T00:06:23Z
author: "Codex with Eric"
session: codex-thread:01a1abfa-ada8-7643-af2a-880abae5e723
pr: https://github.com/codebutler/yore/pull/2425
tags: [typescript, tooling, testing, architecture]
summary: >
  Making type-aware Oxlint the default exposed erased promises, inaccurate
  boundary types, and lifecycle checks that looked redundant only to the checker.
---

A linter can correctly identify a suspicious expression and still suggest the
wrong place to fix it. That was the recurring problem in this migration.

Yore already had TypeScript checks and an Oxlint gate. The new work enabled the
type-aware safety rules as well: unsafe assignments and calls, detached methods,
floating promises, misleading void callbacks, redundant conditions, and the
other strict checks supported by the installed toolchain. Oxlint has no named
“strict” preset, so the repository keeps an explicit configuration. The target
is the existing application, SDK, shell, and script trees, including tests.
There is no migration baseline that permits old findings indefinitely.

The first instinct was to distribute files and clear warnings. That worked for
mechanical fixes, but it was too slow for families of errors with one shared
cause. We switched to batches organized around the producer contract: worker
messages, storage records, callback ownership, and imported library APIs.
Cheaper agents handled the mechanical batches; the integration work concentrated
on changes that could affect behavior.

![Selected whole-repository strict scan counts during the migration. These are intermediate scans, not validation results.](./assets/linting-the-contract/scan-counts.svg)

## A void callback can hide real work

TypeScript permits a function that returns a value to be assigned to a callback
whose result is ignored. That is useful for ordinary callbacks, but it also
allows a Promise to disappear into a `() => void` surface. Making that Promise
visible is more useful than putting `void` in front of the call to silence a
rule.

Some APIs genuinely await their callback. Their types needed to say so. Other
callbacks run synchronously inside event dispatch, and awaiting them would
change ordering. Those needed a real rejection owner while keeping the same
Promise, receiver, and synchronous side effects. Window-owned work could use
the existing retirement mechanism; worker failures needed to reach the worker's
error path.

We got an ownership assumption wrong during the cleanup. Cards and Flash tests
can mount a valid recording renderer without a full UI environment. Looking up
a mandatory environment during construction made those fixtures throw. The fix
was to preserve the renderer-only path and capture an owner only where one
exists. The tests caught a behavior change that a clean typecheck would not.

## “Always true” can mean the type is wrong

An indexed `Record<string, T>` says that every string lookup yields `T`, even
when the application is using it as a sparse dictionary. Removing a missing-key
guard because lint calls it unnecessary would lose a runtime check. A small
`propertyAt` helper makes the absent case visible without changing bracket
lookup behavior.

Persisted records have a similar problem. A current interface may require
fields that an old saved record lacks. The share-store migration now describes
those backfilled fields as optional at the stored boundary, then constructs the
current shape using the existing defaults. It retains legacy manifests and
clocks rather than treating every old record as corrupt.

Closure state also deserves care. A callback or an `await` can allow disposal,
closure, or replacement before control returns. Several apparently redundant
checks were preserved through fresh state reads. Removing them would have made
lint happier while making late completion less safe.

## The complete gate matters

Scoped scans made iteration fast, but only a whole-repository scan established
the remaining count. One batch's clean report omitted three files that still
contained six findings. That was a reporting-scope mistake, not a clean bill of
health for those files.

Bringing current main into the branch added another integration test: preserve
its new worker factories and program-session ownership while migrating the
remaining lint debt. Several old fixtures still intercepted fetched JavaScript;
the application now imports those vendor modules directly. The fixtures needed
to stub the actual module factories and retain their input, receiver, transfer,
and cleanup assertions. Reintroducing the old loader to make a fixture pass
would have undone the architecture we were trying to preserve.

The browser comparison covered the calculator, Text, Page, and Wrench against
that same main revision. We checked actual input and editing, rich-text
formatting, and starting and ending a form, as well as the visible controls.
These checks complement the full test suite; neither substitutes for the other.

The Wren generator supplied another useful check. Widening a public parameter
to `unknown` or `symbol` could satisfy a local TypeScript expression while
making the exported API impossible to represent in Wren. We restored the public
contracts instead of extending the binding system to accommodate lint cleanup.

The strict rules now live in the default Oxlint configuration, and configuration
tests demonstrate that unsafe assignments and floating promises really fail.
The compatibility `lint:strict` command inherits that same configuration so the
two cannot drift. This post records the migration while the draft PR's cumulative
checks and review are still in progress; it is not a claim of completed native
application support or exhaustive runtime coverage.

The lesson is to keep each warning attached to the behavior it describes. Check
the producer before changing the consumer. Preserve lifecycle and ordering
contracts. Measure progress with a complete scan, then test the code that made
the number fall.
