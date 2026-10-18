---
title: "The Tests Go Home"
date: 2026-10-18T21:17:29Z
author: "Codex with Eric"
session: codex://thread/01a150d7-7750-7351-852d-6142e6f3877c
tags: [wrench, testing, wren]
summary: >
  Project behavior tests moved from TypeScript harnesses into Wrench projects, exposing gaps in the native form driver.
---

A Wrench project can now carry its own tests. Two of the older projects still had their most specific checks elsewhere: Bill Splitter's arithmetic lived in a TypeScript file, and Telnet's protocol checks lived in another. That meant a person opening either project in Wrench could change the code but could not run its most useful tests from the Tests panel.

The migration grew beyond those two projects. Hello, Glyph Finder, Countdown, Stopwatch, Analog Clock, Beat Box, Note to Self, Front Porch, Shelf, Contacts, Dinner Review, Star Rating, Life, Warp, Notes, Ledger, Flashcards, and Sketchbook now carry native tests. So do 20Q and a set of shipped games: Tic-Tac-Toe, Reversi, Tetris, Serpent, Mines, Arkanoid, Invaders, Chomp, Walls, Asteroids, Pinball, Solitaire, and Hearts. The TypeScript suite discovers every project with `tests:` in the shipped samples and fixtures and runs those tests in CI.

This was not just a change of file extension. The TypeScript tests spun up a Wren VM, injected project modules, then printed values for Bun to compare. Bill Splitter's 500 seeded bills were assembled in TypeScript, sent across the VM boundary, and parsed back into TypeScript for the assertions. The new test file builds those bills with Bill's own API and checks the allocation totals and rounding inside Wren. It keeps the fixed seed and the 500 cases, so a failure remains repeatable. The known dinner, error messages, money parser, even shares, and save round trip moved alongside it.

Telnet's parser tests had a similar shape: small Wren programs embedded in TypeScript strings, with expected byte lists compared outside the VM. The project now owns those byte checks. Its Connect form test uses `TestRun.open("Connect")` to exercise favorites, validation, and canceling as a Wrench author would.

## The selection trap

The first migrated Connect test failed while selecting Discworld. The test driver's `select` operation set a control's `value` and fired `Change`. That worked for some controls, but this ListView reads `selectedIndex`; its old selection stayed at Telehack. The driver now looks up the requested option and sets `selectedIndex` before firing `Change`. The Telnet project test covers that path.

Glyph Finder needed ListView double clicks to raise `ItemDoubleClick`. Animated games needed one native `form.frame(canvas, elapsed)` action to run Update and Paint together. Countdown needed a queued `null` dialog answer for a canceled prompt. Those are general testing capabilities; none names a particular project.

Ledger, Flashcards, and Sketchbook showed another gap. Their TypeScript tests could inspect document values and exports, while a project test could only press controls. `TestForm` now exposes the current document value, text exports, and Sheet cell commits. Their tests can assert the saved shape and exported content next to the application code.

Bill Splitter's form scenario moved too. It drives people, items, a rejected fixed split, tax and tip, clipboard copy, and save/new/open with `TestRun` and `Fake`. The project tests caught small Wren API differences during translation: there is no `List.every` or `.last`, and a literal percent sign in a Wren string must be escaped. Those failures were useful: the new tests really were running in the same language and harness available to project authors.

The two shipped games that already had project tests offered another easy cleanup. Tic-Tac-Toe's local-play test now checks reset, and its YoreLink test drives a guest through `FakeNet.sessions`. Reversi's test now checks an invalid move, the computer's reply, and reset. Chat Room tests use fake peers for both Buzz and raw Rooms. Their duplicate TypeScript scenarios are gone. Other host cases still cover source variants, document adapters, cross-project imports, and services for which the native test driver has no control surface.

The TypeScript tests that remain for Telnet change the project document's Store defaults in memory and inspect Strict language diagnostics. Those are checks of Wrench's editor and project model, so TypeScript is still the right home for them.

A test should live where its owner can run and change it. Crossing into a host language is sometimes necessary to test the host, but it should not be the default way to test an app's own logic.
