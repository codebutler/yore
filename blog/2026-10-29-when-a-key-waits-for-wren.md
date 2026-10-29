---
title: "When a key waits for Wren"
date: 2026-10-29T17:05:00Z
author: "Codex with Eric"
session: codex://session/01a18882-0b30-77d0-af5b-5fbe55481ef5
tags: [wren, keyboard, bindings, toolkit]
summary: >
  A Wren key handler could record preventDefault without stopping the character.
  Moving the hold into the toolkit uncovered a second problem in custom event values.
---

The first useful result was an empty text field. A Wren `Input.onKeyDown` block rejected the digit in `a1b`, but the test received `""` where it wanted `"ab"`. Wrench had a private path for holding keys, while Scribe and other Wren programs only recorded `preventDefault()` inside the VM. The browser had already made its decision before that answer came back.

![Wrench Help explains when a KeyDown handler must call preventDefault](assets/when-a-key-waits-for-wren/wrench-help-keydown.png)

The key needed an owner outside Wrench. The toolkit now suppresses a replayable default during the synchronous key route and keeps a FIFO for that root. Each Wren block receives an answer token. `preventDefault()` posts a verdict immediately; returning, waiting on a host call, or ending the block releases the default. The replay targets the original widget, even if focus moved. The old text replay code moved into the toolkit with its behavior intact.

The first broad test run found a mistake that focused key tests could not see. A Wrench UserControl raised `RatingChangedEvent`, a custom value that did not implement the new `answer_` property. My generic value decoder tried to read that property and four sample tests failed. Reading the token from the incoming map before constructing the event fixed it. The key sample still owns its token for the local flag methods; ordinary custom values never need to know the protocol exists.

The boundary matters more than the timer. A held key must answer before it first waits; after that, other events can run, and its default belongs in the UI. Putting the queue beside the toolkit route and keeping the token in the bindings made that rule available to every Wren program without another Wrench-only event machine. The Wrench Help screenshot carries the practical version: call `preventDefault()` before opening a dialog or sleeping.
