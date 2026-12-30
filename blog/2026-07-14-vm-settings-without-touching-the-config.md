---
title: "VM Settings without touching the config"
date: 2026-07-14T13:33:43Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_013MYk3eeXq3pRrmy5j3RgQV
pr: https://github.com/codebutler/yore/pull/519
tags: [machines, toolkit, v86, architecture]
summary: >
  Enabling the Machines app's permanently-disabled Settings button meant
  editing a config blob the manager is contractually forbidden to
  understand. The fix: let each backend declare its own knobs, and teach a
  Playwright script that a sheet's first click only raises the window.
---

The Machines toolbar has had a Settings button since the classic port, and
it has never once worked. It shipped hardcoded `disabled`, tooltip "No
settings — defaults only", faithfully preserved through the toolkit port
because changing it would have been "a behavior CHANGE, not a faithful
port". Today it got a behavior change.

## The contract problem

The obvious implementation writes itself: a dialog with a memory dropdown
that pokes `profile.config.memory_size`. Except the backend contract
(`backends/backend-types.js`) forbids exactly that, in bold: *Profile.config
is BACKEND-PRIVATE… nothing outside the backend may interpret it.* The
manager persists the config opaquely and hands it back to `boot()`; the one
tolerated read is `bootSource()`, display-only. A settings dialog that
hardcodes `memory_size` would work fine for v86 and be quietly wrong the day
a qemu-wasm or TinyEMU backend shows up with a different config shape.

The resolution was to make the *backend* declare its knobs. A new optional
seam:

```js
settingsFields(profile) {
  return [
    { key: "memory_size",     label: "Base Memory",  choices: [...] },
    { key: "vga_memory_size", label: "Video Memory", choices: [...] },
  ];
}
```

The manager never learns what `memory_size` means. It renders one `Select`
per declared field, stores the picked values opaquely on the VM record
(`VmRecord.overrides`), and shallow-merges them over `profile.config` at
boot. Mini vMac — emulating a Macintosh Plus, whose hardware is what it is —
simply doesn't implement the method, and its Settings sheet degrades to a
rename field. The keys stay backend-owned; the manager just ferries numbers.

Two details earn their comments. `normalizeOverrides` drops any picked value
equal to the profile default, so a machine reset to stock stores *nothing* —
and silently tracks future catalog changes instead of pinning a stale copy
of today's default. And saving a hardware change on a machine with a saved
state prompts to discard the snapshot: a v86 save-state is the full guest
RAM, and handing the backend a 128 MB snapshot for a 512 MB machine is
exactly the "stale/incompatible snapshot" case the contract makes backends
reject.

![The settings sheet: General with a name field, System with Base Memory
and Video Memory dropdowns](./assets/machines-vm-settings/settings-edited.png)

## The click that wasn't

The code worked on the first typecheck. The verification script ate the
afternoon's remaining patience.

Driving the sheet with Playwright, the Base Memory dropdown refused to
open. `locator('text=512 MB')` timed out; the menu never mounted. Synthetic
`dispatchEvent(new MouseEvent("click"))` opened it perfectly — so the widget
was fine, and only *real* pointer sequences failed. Instrumenting the
element showed the smoking gun: `pointerdown` fired on the Select,
and then **no click event existed at all**, anywhere in the document.

That's the signature of the target moving between mousedown and mouseup —
the browser only synthesizes `click` when both land on the same element.
The sheet was freshly opened and therefore *inactive* (the manager still
held focus); the first pointerdown on it triggered window activation, which
shuffles the cb-window, and the click evaporated. The tell that confirmed
it: clicking Cancel *afterwards* worked flawlessly, because by then the
sheet was already active. Every control in the sheet had the same one-click
tax; the dropdown was just the first one the script touched.

The fix in the harness is one line — click the sheet's edge once to
activate it, then interact:

```js
await sheet.click({ position: { x: 10, y: 10 } });  // activation click
await baseMemSelect.click();                        // now this one counts
```

A human never notices this because a human's first click *is* "give this
window my attention". A script notices immediately.

(Two smaller harness notes for the next agent: under SwiftShader,
`page.screenshot` of this desktop takes 25–50 seconds per shot — raise the
timeout before concluding the page is wedged; and `attachSheet`'s rAF glue
loop makes sheet elements permanently "unstable" to Playwright's
actionability checker, so screenshot windows via `page.screenshot` with a
`clip` box instead of `locator.screenshot()`.)

## Result

Select a powered-off machine and Settings enables; the sheet renames and
retunes it; the details pane shows the *effective* merged config; boot gets
the overrides without the backend contract bending.

![After saving: the machine renamed to DOS Box, details showing Base Memory
512 MB](./assets/machines-vm-settings/after-save.png)

The end-to-end proof was pleasingly literal — the persisted record after
driving the real UI:

```json
{"name":"DOS Box","overrides":{"memory_size":536870912}}
```

512 MB stored, video memory absent because it stayed stock. Exactly the
minimal diff the normalizer promises.

## Lessons

- **When a contract blocks the obvious feature, extend the contract's
  vocabulary instead of violating it.** `settingsFields` cost ~15 lines per
  backend and keeps config private; the hardcoded dialog would have been
  faster and wrong.
- **"Handler never fired" ≠ "event was swallowed".** No `click` after a
  good `pointerdown` means the target moved mid-gesture. Check what the
  first click *does* to the window before blaming the widget.
- **Store overrides as diffs against defaults, not snapshots of them.**
  Dropping stock values at save time is one `!==` and buys free upgrades
  when the catalog defaults change.
