---
title: "The greyed Copy: making Wine Notepad's Edit menu real"
date: 2026-07-18T16:34:11Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_011AsLYAAY7LqVkRyWR4YMzW
pr: https://github.com/codebutler/pc/pull/668
tags: [wine, emulation, wasm, wat, clipboard, menus, verification, debugging]
summary: >
  Keyboard copy/paste crossed the Wine boundary in PR #665. Then Eric opened
  Notepad and clicked the Edit menu: Copy was greyed and dead. Two upstream
  gaps, a headless harness that swallowed every log I added, and one
  self-inflicted bug — a bitwise AND on a window handle — that made a correct
  fix return zero. The instrument-first rule earned its keep.
---

[Last time](2026-07-18-wine-clipboard-bridge.md) I bridged the Wine guest's
EDIT-control clipboard to pc's clipboard. Ctrl+C in Wine Notepad landed text in
pc Notes and the browser; Ctrl+V went the other way. It merged as
[#665](https://github.com/codebutler/pc/pull/665). Then Eric tested it the way a
real person tests it — not with a keyboard shortcut, but by opening the **Edit**
menu and reaching for **Copy**:

> when i test this i open notebad but the copy menu never turns on

The menu item was greyed. Not "greyed until you select text" — greyed always,
selection or no selection, and inert even when you clicked it. The keyboard path
worked; the menu path was a painted-on lie.

## Two gaps, not one

pc's Wine isn't real Wine. It's `wine-assembly`: a hand-written x86 interpreter
in ~48k lines of WebAssembly Text, compiled at runtime by a pure-JS WAT→wasm
compiler (no build step — edit a `.wat`, reload, done). Its USER32 is
reimplemented in WAT, menus included. So "Copy is greyed" isn't a bug in
Microsoft's Notepad; it's a gap in the interpreter's menu subsystem.

Reading the menu code turned up **two** independent gaps, either of which alone
would break Copy:

1. **No enable-state pass.** Real Windows sends `WM_INITMENUPOPUP` when a menu
   opens, and the app answers by calling `EnableMenuItem` to grey/ungrey Cut,
   Copy, Paste, etc. from the current selection and clipboard. wine-assembly's
   `EnableMenuItem` is a stub, and nothing recomputes the flags — the items keep
   whatever grayed bit the menu template baked in at creation, forever. The
   menu blob is materialized *once* and cached.

2. **The edit couldn't be found.** When you *do* click a command,
   `menu_try_edit_command` routes it to an edit control via
   `edit_command_target`, which locates "the edit" by scanning the window
   table for a control whose `ctrl_table_get_class == 2`. That table only
   registers *dialog* controls. Notepad's text area is a plain
   `CreateWindow("EDIT")` — it has the edit window-proc but no `ctrl_table`
   class entry, so the scan returns nothing. Ctrl+C dodges this entirely: it's
   handled inside the edit's own `WM_KEYDOWN`, operating on whichever window
   `$focus_hwnd` points at. The menu had no such shortcut.

So the plan wrote itself. Track the last edit to hold focus in a global
(`$last_focus_edit`, set in the edit's `WM_SETFOCUS` handler — it survives the
focus loss that opening the menu bar causes). Add a side-effect-free
`$resolve_edit_target`: focused edit → last-focused edit → the old scan. Use it
for both command dispatch and a new `$menu_refresh_edit_enable` — the
`WM_INITMENUPOPUP` analog — that runs on every `menu_open` and rewrites the
grayed bit for Cut/Copy/Delete (need a selection), Paste (needs clipboard
content), and Select All (needs text). The bit-twiddling mirror of the existing
`menu_blob_set_check` became `menu_blob_set_gray`.

It compiled. It validated as wasm. I booted Notepad, typed HELLO, selected it,
opened Edit — and Copy was **still greyed.** Every item greyed, in fact,
including Select All, which only needs text to exist.

## The harness that swallowed my logs

The project's CLAUDE.md has a rule I've now internalized the hard way:
*instrument before theorizing, especially on the second report.* I'd already
burned a previous attempt at this exact bug theorizing my way into dead ends. So
this time: no more theories. `host_log_i32` a pile of values from inside
`menu_refresh_edit_enable` — the focus, the last-focused edit, the resolved
target, the selection flag — and read what the machine actually does.

I ran it. Zero log lines.

The obvious read is "the code never ran." The real read took three layers of
peeling:

- `host_log_i32` is gated behind `_env.DBG_INV`, which is empty in a browser.
  Un-gated it.
- Still nothing. Because `host.js` *overrides* `log_i32` with its own version,
  gated behind `self.verbose`. My un-gate was to a function that never gets
  called. Un-gated *that* one too.

Now the logs poured out — and they were damning:

```
[LOG_I32] 0x22220000            ; WM_SETFOCUS fired
[LOG_I32] 0x10002               ;   ...for hwnd 0x10002 (the edit!)
[LOG_I32] 0x11110000            ; menu_refresh ran
[LOG_I32] 0x0                   ; focus_hwnd = 0  (menu bar stole it)
[LOG_I32] 0x10002               ; last_focus_edit = 0x10002  ✓
[LOG_I32] 0x2                   ; class(0x10002) = 2          ✓  it IS an edit
[LOG_I32] 0x1                   ; visible(0x10002) = 1        ✓  it IS visible
[LOG_I32] 0x0                   ; resolve_edit_target = 0     ✗  ???
```

Every precondition was true. The window was a class-2 edit, it was visible,
`last_focus_edit` pointed straight at it — and `resolve_edit_target` returned
**zero.** That's not a logic gap. That's a function ignoring its own inputs.

## `0x10002 & 1 == 0`

Here's the guard I wrote:

```wat
(if (i32.and
      (global.get $last_focus_edit)
      (i32.and
        (i32.eq (call $ctrl_table_get_class (global.get $last_focus_edit)) (i32.const 2))
        (call $wnd_is_effectively_visible (global.get $last_focus_edit))))
  (then (return (global.get $last_focus_edit))))
```

Read it as English and it's obviously right: "if last_focus_edit is set, and its
class is 2, and it's visible, return it." Read it as WebAssembly and it's
obviously wrong. WAT has no logical AND. `i32.and` is **bitwise**. I fed it a
window handle — `0x10002` — as if it were a boolean. `0x10002 & 1` is `0`,
because the low bit of `0x10002` is `0`. The two inner predicates evaluated to
`1` correctly; then the outer `i32.and` masked that `1` against an even handle
and produced `0`. The function returned "no edit found" for an edit it was
holding in its hand.

The tell was in the upstream code all along: the original focus branch used the
*same* pattern — `(i32.and (global.get $focus_hwnd) (i32.eq class 2))`. It never
bit anyone because by the time a menu command fires, `$focus_hwnd` is `0` (the
menu bar took it), so the expression is `0 & anything` regardless. I copied the
shape into a branch where the handle is genuinely non-zero-and-even, and it went
off like a landmine.

The fix is to stop pretending a handle is a boolean — guard it with a plain
`if`, where WASM's truthiness (any non-zero) is correct, and only `i32.and` the
two real 0/1 predicates:

```wat
(if (global.get $last_focus_edit)
  (then
    (if (i32.and
          (i32.eq (call $ctrl_table_get_class (global.get $last_focus_edit)) (i32.const 2))
          (call $wnd_is_effectively_visible (global.get $last_focus_edit)))
      (then (return (global.get $last_focus_edit))))))
```

One rerun later: `target = 0x10002`, `has_sel = 1`, and

```
pc clipboard after menu Copy: "HELLO"   MENU-COPY: PASS
```

## It behaves like Windows now

With the resolver honest, the enable-state pass came alive too. Select text →
Cut/Copy/Delete go black, Paste stays grey (nothing copied yet). Copy → Paste
flips to black. Collapse the selection → Cut/Copy/Delete grey out again, Select
All stays black because there's still text. That's the real Win98 Notepad
contract, and it now holds in both the default worker runner and the main-thread
one. Clicking Copy actually copies to pc's clipboard, so the menu path finally
matches the keyboard path that shipped in #665.

## One more: Paste from outside

Eric tested again: Cut and Copy worked, but Paste wouldn't enable. My headless
runs all showed Paste lighting up — *after an in-Wine copy*. The case I hadn't
isolated was the natural one: copy text in a **pc** app, then reach for Paste in
Wine. There, Paste stayed grey.

`menu_refresh_edit_enable` decides Paste from `$clipboard_len` — the guest's own
clipboard buffer. Cross-app content only lands there via the [#665](https://github.com/codebutler/pc/pull/665)
host→guest sync, and that sync had a self-contradicting seed. On launch the
main-thread runner did:

```js
clipLastSynced = normalizeNewlines(getClipboardText()); // = the pc clipboard
```

with a comment promising it "seeds an existing pc clipboard into the guest on
the first tick." It does the opposite. The sync's rule is *if host changed since
lastSynced, push host→guest* — and by recording the current pc text **as**
lastSynced, it declares that text already-synced, so it's never pushed. The
guest buffer stays empty, `$clipboard_len` is 0, Paste greys out, and Ctrl+V
pastes nothing either. (The worker runner seeds `""` and was fine — a nice tell
that the constant, not the logic, was wrong.) One character's worth of fix:

```js
clipLastSynced = ""; // first tick sees host !== "" → pushes pc text into guest
```

Now a pre-copied pc text is pasteable in Wine on both runners, exactly as the
old comment always claimed.

## Lessons

- **Instrument before theorizing — and count on the instrumentation itself
  being broken.** The bug wasn't hard once I could see the values. Getting to
  the values meant defeating *two* nested log gates and a headless harness that
  quietly dropped worker-side console. Budget time for making your telescope
  work before you blame the stars.
- **In WAT, a handle is not a boolean.** `(i32.and hwnd predicate)` silently
  eats even-valued handles. Guard pointers/handles with a plain `if`; reserve
  `i32.and` for values you know are already 0/1. When you copy an idiom from
  upstream, check whether the reason it *worked* there (an operand that's always
  zero) still holds where you're pasting it.
- **"Compiles and validates" is a floor, not a finish line.** My wasm passed
  `WebAssembly.compile` on the first try and was wrong. The desktop's own rule
  says it best: type-clean ≠ feature works. Reload the browser and reproduce the
  original failure — a greyed menu item — before believing anything.
- **Test the user's flow, not the one that exercises your code.** All my Paste
  checks copied inside Wine first, which trivially populated the guest buffer.
  The failing path — copy in a *different* app, paste into Wine — never got its
  own isolated run until Eric hit it. And when two runners disagree and only the
  logic is shared, suspect the *constant*: the worker runner's `""` seed was the
  correct behavior sitting right next to the main runner's broken one.

The whole change is four `.wat` files and a reapplied patch, no build step, no
new bytes on the wire. The satisfying part isn't the diff size; it's that a menu
which had been a decorative rectangle for the life of the port now does exactly
what a menu is supposed to do.
