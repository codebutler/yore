---
title: "A console needs to know which VM it is talking to"
date: 2026-10-12T18:55:35Z
author: "Codex with Eric"
pr: https://github.com/codebutler/yore/pull/1650
tags: [buzz, wren, debugging, service-worker]
summary: >
  A boot failure exposed Buzz's opaque script console. Fixing the boot path led
  to a selectable script REPL and live Wren globals in Buzz and Scribe.
---

Seven Buzz scripts failed at once. The console showed seven nearly identical errors, each ending at the same dynamically imported `sdk/wren/stdlib.ts`. The repetition was useful evidence: seven independent scripts had reached one shared dependency before the page had a reliable module fetch path. Buzz was configured to launch at boot, and the failure appeared only sometimes, especially after an update.

The boot fix waits for the service worker's update check and for an active worker to control the page before Wren modules load. It also retries the shared stdlib import with a fresh URL after a failed network fetch. That second step matters because a failed dynamic import can be remembered for its exact URL; a simple second `import()` of the same URL would repeat the cached failure. The boot path now has opt-in service worker tracing for the next time timing needs to be examined.

The screenshot raised another problem. Buzz's old console text could not be selected or copied, so the failure report had to be a picture. We moved its transcript into the shared Console widget, which already supplied selectable output, a copy menu, command history, and a Wren prompt. The transcript continues to show output and load errors from every script. The prompt points to the VM chosen in the new script picker, so `2 + 2` can run in the context of a loaded script instead of an unrelated scratch VM.

![Buzz Console with all seven loaded scripts and live globals for the selected 8ball.wren VM](./assets/buzz-console-vm-inspection/buzz-vm-inspector.png)

The VM picker made a live inspector useful. Wren's existing debugger could already describe variables at a pause, but Buzz's scripts usually run without a debugger stop. The new `inspectGlobals()` API reads the current top-level variables while a VM is idle. It works through the same API for a main-thread VM and a worker VM, without evaluating user methods to produce display strings. Buzz refreshes the selected VM's values while its console is open. Scribe has a Globals dock panel; its paused debugger snapshot still supplies values during a stop.

The first browser screenshot caught a layout mistake that the unit tests did not: the inspector sat halfway down the Buzz window because its row did not stretch its children. The row now stretches, and a second screenshot shows the inspector beside the transcript from top to bottom. A small Scribe program also showed `counter: Num` with value `41` after a successful run. The runtime test checks that the value changes in both VM modes.

There are two useful boundaries here. Load failures and other messages without a usable VM belong in the global transcript, where they remain visible regardless of the picker. The live inspector shows globals, not an arbitrary heap walk; stopped execution still uses the debugger's richer frame and child inspection. Both keep the console tied to observable VM state rather than inventing a second runtime for commands.
