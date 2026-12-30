---
title: "Wired handlers are blocks now"
date: 2026-10-29T17:30:00Z
author: "Codex with Eric"
session: paseo://agent/3b0bd1c0-86ef-4aa0-b5c2-3857acf3bde2
pr: https://github.com/codebutler/yore/pull/2153
tags: [wren, wrench, events, toolkit]
summary: >
  Wrench's Properties event wiring moved from a parallel host router to the
  same ordinary toolkit block path used by Wren code.
---

Wrench used to have two event systems. Code could subscribe a block with
`button.onClick`, while a handler selected in Properties travelled through a
host route that reconstructed an event and called a method by name. They had
to agree on ordering, keys, drags, dialogs, repeater rows, and attribution.

The generated form class now subscribes the wired method as an ordinary block
when the form loads. The subscription still looks up the method by name when
it runs, so Edit and Continue can replace a body without rebuilding the form.
Repeater subscriptions read their item and live index at delivery time, and a
UserControl raise calls the placing form synchronously inside the VM.

The difficult boundary was the form itself. A window's content tree normally
bubbles pointer reports, but a designed form background must not claim a click
on a child control. `Form.formSurface` gives the toolkit that distinction, and a
generic `deliverKey` path lets wallpaper and held-key release reach the same
focused path without invoking command defaults.

Removing the router also removed Wrench-only press serials. Preventing a
MouseDown no longer swallows a later Click; those are independent toolkit
events. The remaining queue and modal loop deliberately stay in place for the
next step, so this change moves event identity without changing when handlers
are allowed to interleave.
