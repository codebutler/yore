---
title: "One window policy for two hosts"
date: 2026-10-06T09:29:11Z
author: "Codex with Eric"
session: codex://thread/01a1107f-417e-7f71-a2c4-4948f5fab8c9
tags: [windows, native, scripting, architecture, rendering]
summary: >
  YoreNet Status, scripted window geometry, and modal awareness now ask the
  shared window system for decisions that previously depended on browser peers.
  A followup also places modal-owned sheets in their parent's browser host.
---

The browser and native desktop can paint the same toolkit window, but three small pieces of policy still assumed a browser frame was present. YoreNet Status looked up that frame to install its close action. Scripting looked it up to keep a moved window on screen. Awareness read a count kept by the DOM dialog host. Each worked in a browser and could fail or go silent in the native host.

The useful discovery was that most of the policy already had a semantic home. `DesktopWindowSystem.prepareClose()` executes a close action stored against the toolkit `Window`. The Status window only had to register its action there. The shared window manager already brought semantic windows forward, and its drag clamp already used `Window.frame()` and the working area. Scripted movement now uses that same clamp.

![YoreNet Status window on the desktop, showing its offline state and Connect button](./assets/semantic-window-policy/status.png)

Modality needed a slightly deeper change. The browser dialog host counted modal backdrops and sheets as it created and removed DOM nodes. The native renderer has no such nodes. The shared window system, however, admits every transient into an exact registration lifetime, controls input ownership, and releases it on dismissal. Its new modality query counts only current transient admissions. Awareness reads that query and receives a window change when a transient enters or leaves. A sheet remains distinct from a screen modal, so a sheet alone does not suppress Butler's proactive tips.

Native GUI verification caught an additional detail that a close-action unit test missed. Status hides with a delayed minimize. Its visibility helper used only `minimized`, so immediately after close it still reported visible even though the semantic frame had become closed and invisible. Reading all three semantic flags makes the tray toggle correct through that transition and allows an immediate reopen to cancel the pending hide.

The browser and native checks covered closing and reopening Status, clamping a scripted Calc window at both edges, raising Calc through scripting, and modal and sheet admission and cleanup. A reference browser checkout showed the Status card still paints identically. It also exposed a renderer stacking issue: a sheet parented to a screen modal was counted and positioned but hidden behind the modal host. The boundary change left that issue visible for a focused followup.

## The sheet was in the wrong paint tree

The followup began with a real browser repro on the merged base. The modal was visible at semantic z `100501`; its sheet was also marked visible. Yet the modal frame lived in `.yore-modal-host` at body z `100500`, while the sheet frame lived under `#content`. At the center of the sheet, `elementFromPoint` returned the modal's dim layer. The screenshot showed a taskbar button for the sheet and no sheet on screen.

![A screen modal covers its own sheet even though both windows are visible](./assets/semantic-window-policy/sheet-before.png)

Two boundaries had crossed. The browser mount sent every non-modal window to the desktop root, including a sheet whose parent was inside a modal host. The sheet pin then wrote the parent's z index back onto the sheet, erasing the `parent + 2` slot assigned by `DesktopWindowSystem`. Raising the z number alone could never lift an element out of `#content` past the modal host's stacking context.

The DOM projection now carries a modal destination through each owned sheet, including sheets on sheets. Those frames stay in the same modal host as their parent. The sheet pin moves geometry but leaves its semantic z slot alone; the dim uses the slot between parent and child. The browser measured `100501`, `100502`, and `100503` for modal, dim, and sheet. A second nested sheet reached `100505`. Ordinary sheets still mount under the desktop root.

![The sheet paints and accepts input above its modal parent](./assets/semantic-window-policy/sheet-after.png)

Closing nested sheets in the browser removed each dim and restored input to the next owner; closing the modal removed its host. The native GUI regression exercised the same nested ownership, z slots, and awaited disposal without another native presentation rule. The useful lesson is that shared z policy and host placement solve different parts of stacking: a correct number cannot escape the wrong DOM stacking context.

The lesson is to ask the owner of a decision. A renderer can describe what it painted; the window system knows which window exists, which transient owns input, and whether a close was accepted.
