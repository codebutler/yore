---
title: "One VM at a time in the Wren console"
date: 2026-10-15T03:04:58Z
author: "Codex with Eric"
session: "codex://thread/01a13d72-799d-7593-95ad-6993e9d15f65"
pr: https://github.com/codebutler/yore/pull/1726
tags: [buzz, wren, console, toolkit]
summary: >
  Buzz's Wren console now puts the VM list, an inspector tree, and the selected
  VM's console in three resizable panes. Its prompt finally offers Wren member
  completion from the script running in that VM.
---

Buzz can run several Wren scripts at once, each in its own VM. Its old console made that arrangement oddly hard to see: a select box chose the VM for input, a transcript combined output from every script, and a text block on the right printed the chosen VM's globals. The input had Wren coloring, but typing a member name after a dot offered no help.

The new shape gives each concern a place: a VM list on the left, an inspector in the middle, and a console filling the rest of the window. Both dividers use the toolkit's `SplitView`, so their widths can be adjusted and remembered. Picking a VM changes the inspector and the transcript together. Output still arrives from all the running scripts, but the visible console shows only the selected one's lines; each line retains its VM identity in the buffer so switching back restores its history.

![Buzz's three-pane console with dice.wren selected and Chat member completions open](./assets/wren-console-three-panes/buzz-console.png)

## A language field is not a language service

The prompt was already a `CodeEditor` with `language: "wren"`. That explained the colored text, but the editor had no completion scope. Scribe and Wrench wire their editors to the Wren language service; Buzz had stopped after setting the language name.

The selected script's source now travels with its VM handle. Buzz's console gives the language service that source plus a scratch unit for the current prompt. The service can then offer names that belong to the selected script and members from the imports it actually uses. A browser check with `Chat.` showed the Buzz `Chat` methods, and Tab accepted `action`. Changing VMs refreshes the scope as well as the transcript.

## The inspector's honest boundary

`inspectGlobals()` supplies each global's name, type, displayed value, and a child count. The old view flattened that into a multiline string. A toolkit `Tree` now shows each global as a branch with its displayed value beneath it. The live VM inspection API does not yet expose the deeper object children through this console path, so the tree does not pretend to navigate them. That is a separate extension to the VM protocol if the inspector needs full object traversal later.

Verification had one distracting turn: the full repository suite, run alongside typecheck and browser checks, timed out in Wren formatter tests. The formatter tests passed when rerun alone with a suitable timeout. The focused console test, lint, formatting, and typecheck passed; the browser confirmed VM switching, the three-pane layout, and completion acceptance.

The useful lesson here is that a prompt can look like a language-aware editor while lacking the service that supplies names. The other is to carry VM identity with output from the moment it enters the buffer. Filtering a shared text blob at render time would never give each VM a coherent console history.
