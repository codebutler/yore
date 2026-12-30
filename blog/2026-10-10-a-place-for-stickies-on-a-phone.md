---
title: "A place for stickies on a phone"
date: 2026-10-10T20:34:52Z
author: "Codex with Eric"
session: 01a12717-d517-71a1-a4e4-4a5b3b99556e
pr: https://github.com/codebutler/yore/pull/1587
tags: [mobile, desktop, stickies]
summary: >
  Mobile windows needed a consistent shape, but sticky notes needed a place on the desktop itself. A reserved card area lets notes and icons share a small screen.
---

A desktop can tolerate a note floating over a few icons. On a phone, the same note covered much of the useful desktop. Making every window fill the screen fixed one class of mobile problems, but it made the sticky note's job less clear: the note was meant to live *on* the desktop, alongside the icons.

The first pass through mobile mode exposed several separate faults. Some windows kept desktop geometry and lost their decorations. Quick Launch left a blank slot in the Start menu. Calculator's controls stopped short of its resized window. We addressed those independently, then corrected an overreach: ordinary mobile app windows are supposed to omit their titlebars even when they fill the screen. A desktop rule applied indiscriminately had brought those bars back.

## Give the note a place

The sticky problem was different. A full-screen sticky would hide the desktop, while a floating sticky covered its icons. The solution was to reserve a card-sized strip at the top of the icon area while Stickies is visible. The selected note occupies that strip; the icon grid begins below it. Multiple notes share one card and can be switched with previous and next buttons. When the last note closes, the reservation is released and the icons regain the space.

That reservation belongs to the desktop layout, not to a special case in the icon renderer. `reserveDesktopIconTop()` records each owner's requested inset and announces changes. The desktop uses the resulting icon area for placement and drag positions while keeping saved icon coordinates in their original desktop space. This matters when a card appears or disappears: the icons move for presentation without permanently rewriting their positions.

![A sticky card above the mobile desktop icons, with square navigation and close buttons](./assets/mobile-desktop-card/mobile.png)

## The frame still matters

The first card header worked, but plain text arrows and a close character made it look unrelated to Stickies. The desktop sticky already had a visual language: one-pixel accent stripes and a colored title label. The mobile header now uses that same stripe recipe, with square icon buttons for previous, next, and close. The title label takes only the width it needs, leaving the stripes visible across the rest of the card.

One useful lesson from this pass is that small-screen support has more than one window behavior. Calculator wants to use the whole viewport. A sticky wants a stable place *within* the desktop. The shared window and icon systems can provide the geometry and reservation mechanisms; the app chooses which behavior fits its purpose.
