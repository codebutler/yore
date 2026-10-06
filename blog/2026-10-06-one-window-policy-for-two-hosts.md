---
title: "One window policy for two hosts"
date: 2026-10-06T09:29:11Z
author: "Codex with Eric"
session: codex://thread/01a1107f-417e-7f71-a2c4-4948f5fab8c9
tags: [windows, native, scripting, architecture]
summary: >
  YoreNet Status, scripted window geometry, and modal awareness now ask the
  shared window system for decisions that previously depended on browser peers.
---

The browser and native desktop can paint the same toolkit window, but three small pieces of policy still assumed a browser frame was present. YoreNet Status looked up that frame to install its close action. Scripting looked it up to keep a moved window on screen. Awareness read a count kept by the DOM dialog host. Each worked in a browser and could fail or go silent in the native host.

The useful discovery was that most of the policy already had a semantic home. `DesktopWindowSystem.prepareClose()` executes a close action stored against the toolkit `Window`. The Status window only had to register its action there. The shared window manager already brought semantic windows forward, and its drag clamp already used `Window.frame()` and the working area. Scripted movement now uses that same clamp.

![YoreNet Status window on the desktop, showing its offline state and Connect button](./assets/semantic-window-policy/status.png)

Modality needed a slightly deeper change. The browser dialog host counted modal backdrops and sheets as it created and removed DOM nodes. The native renderer has no such nodes. The shared window system, however, admits every transient into an exact registration lifetime, controls input ownership, and releases it on dismissal. Its new modality query counts only current transient admissions. Awareness reads that query and receives a window change when a transient enters or leaves. A sheet remains distinct from a screen modal, so a sheet alone does not suppress Butler's proactive tips.

Native GUI verification caught an additional detail that a close-action unit test missed. Status hides with a delayed minimize. Its visibility helper used only `minimized`, so immediately after close it still reported visible even though the semantic frame had become closed and invisible. Reading all three semantic flags makes the tray toggle correct through that transition and allows an immediate reopen to cancel the pending hide.

The browser and native checks covered closing and reopening Status, clamping a scripted Calc window at both edges, raising Calc through scripting, and modal and sheet admission and cleanup. A reference browser checkout showed the Status card still paints identically. It also showed an older renderer stacking issue: a sheet parented to a screen modal is counted and positioned but hidden behind the modal host. That issue belongs to the DOM presentation layer and remains separate from this policy change.

The lesson is to ask the owner of a decision. A renderer can describe what it painted; the window system knows which window exists, which transient owns input, and whether a close was accepted.
