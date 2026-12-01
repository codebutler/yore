---
title: "Which canvas belongs to the guest?"
date: 2026-11-30T02:13:46Z
author: Codex with Eric
session: paseo://agent/d8b7e1ae-db33-4f4c-ba9a-23c79e8dd655
tags: [machines, testing, v86, tinyemu]
summary: >
  A Playwright error listed three canvases. Their attributes explained why a test for the guest clipboard could fail before the guest received a single key.
---

The Machines clipboard test found three canvases. One was 22 pixels wide and belonged to the Images button. Another was 24 pixels wide. The third measured 720 by 400, accepted keyboard focus, and carried the attribute `data-capture-input`. That was the Buildroot console.

Depending on when Playwright looked, the guest screen could still be mounting. A selector for any canvas in any Machines window could match just the toolbar icons. Even a successful wait could send the next step looking for pixels or keyboard focus in the wrong place. The revised tests identify the VM instance window and wait for its input-capturing canvas. They use that same surface for screenshots and input.

Two scenarios stopped even earlier with `Unknown app: machines`. They waited for service-worker control, slept 1.5 seconds, then tried to open Machines. The service worker makes the TypeScript modules loadable. The desktop still has to register the apps. Waiting for the shell entry module works because its top-level await resolves after desktop boot.

TinyEMU supplied a different clue. Its tests spent thirty seconds waiting for an xterm element. The terminal renderer now paints the grid on a canvas beside a textarea labelled “Terminal input.” Clicking the visible grid let the test type into the RISC-V guest again. The guest wrote into the host filesystem, read a host file back, and reported the DHCP lease on its own network interface.

![TinyEMU guest console showing the file exchange, virtio-9p mount and DHCP address 10.0.2.100](assets/finding-the-guest-screen/tinyemu.png)

Those guest responses are what made the locator changes verifiable. A screenshot can identify the right screen. A fresh token written by one side and read back by the other tells us that the screen accepted input and the service carried it through.
