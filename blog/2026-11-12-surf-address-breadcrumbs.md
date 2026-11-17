---
title: "An address bar you can click through"
date: 2026-11-12T14:48:11Z
author: Claude with Eric
session: "Paseo workspace 25nhaapq, zealous-horse"
tags: [surf, filer, toolkit, focus, address-bar, wrench, security]
summary: >
  Surf's address bar is now the same breadcrumb field Filer uses: every
  address reads as origin / folder / page, each part a link. Getting there
  meant splitting the widget into a generic AddressField that Wrench can now
  place, and finding out why a field that opened would close itself four
  milliseconds later.
---

A file manager's path bar and a browser's address bar are the same idea:
a location you can read, click back up through, or type over. Our timeline
gave them two different controls anyway. Finder and Explorer got
breadcrumbs; browsers got a plain text box with a URL in it. Surf now takes
the other branch. Every address, web pages included, reads as clickable
parts.

![Surf before: a plain text box holding file:///System/Web/Welcome%20to%20YoreNet.html](assets/surf-address-breadcrumbs/surf-before.png)

![Surf after: the same address as crumbs — file:/// System / Web / Welcome to YoreNet.html](assets/surf-address-breadcrumbs/surf-after.png)

## Three PRs, smallest first

This started as a one-line complaint: Filer's dashed focus ring stopped
short of the type-a-path toggle at the end of the field (#2386). Fixing it
meant reading `PathBar`, which turned out to draw its own Back, Forward and
Up buttons, even though Filer and Archiver already declared those as window
commands. #2387 removed the duplicates, moved the buttons into each app's
toolbar as commands, and renamed what was left to `PathField`, since it was
now one field and not a bar.

With the nav buttons gone, nothing in the widget was about files except
three questions: how does a path split into crumbs, what does typing
complete to, and is a typed path acceptable? So the third step pulled the
interaction out into `sdk/gui/address-field.ts`. It holds the crumb strip,
the switch to a text field, the completion list, and the keys on the
keyboard broker so a dialog's Enter-is-OK doesn't take them. The host
answers the three questions:

```ts
new AddressField({
  crumbs: addressCrumbs,                    // "https://a.test/docs/x" → origin / docs / x
  complete: (text) => addressSuggestions(text, bookmarks, visited),
  accept: (text) => { void navigate(text); return true; },
  onNavigate: (address) => void navigate(address),
  editText: () => focused.view.editAddress(), // type from the peer key, not the friendly name
})
```

`PathField` is now about thirty lines on top of it: folder crumbs, folder
completions, refuse anything that isn't a folder. Filer, Archiver and the
Open dialog came out pixel-identical to `main` apart from the clock.

For Surf, `addressCrumbs` is a pure function with tests: the origin
(`https://example.test`, `yore://neighbors`) is the first crumb, each path
segment is one more, the query and fragment ride on the last, and `file:`
addresses read `file:///` followed by the folders, the same way the path field shows them. Labels are
percent-decoded, because the first screenshot proudly showed
`Welcome%20to%20YoreNet.html` as a crumb.

## The crumb that downloaded a folder

The first real test clicked the `System` crumb on a `file://` page. Surf
opened a Save dialog with a random file name. The local gateway that serves
`file://` to the Gecko engine resolved a folder's home page if it had one,
and otherwise fell through to `readBlob`, which served the folder record as
bytes. Typing `file:///System/` into the old address box did the same thing
before any of this. Nobody hit it because nobody typed folder addresses.
Crumbs invite exactly that.

The first fix served an "Index of /System" page, the way a browser lists a
`file:///` folder. It looked right and it was wrong. An automated security
review pointed out that any local page's script could fetch that index and
list the disk. The gateway already serves any file a local page can *name*.
A listing hands it the names. The first guard, allowing an index only with no
`Referer` or one from another index, failed the same review: a script can
send a request with no referrer, and Gecko doesn't send `Sec-Fetch-*` headers
to a plain-http gateway, so nothing in the request tells a user's click from
a script. The gateway now fails closed: a folder with no page of its own
answers with a short page saying so, never its bytes and never its contents.

The same review caught two spoofing paths in the crumbs. A decoded `%2F`
turned `evil.test/bank.test%2Flogin` into what read like a second host. A
userinfo prefix (`https://bank.test@evil.test`) put the wrong name first. The
origin crumb is now built from `new URL()`, exactly as navigation parses it,
and pinned outside the scrolling strip so a long path can't push it out of
view. Characters that read as structure (`/ ? # %`) or reorder text
(control and bidi characters) stay encoded in labels.

## Open, focus, gone

The bug that took longest: pressing the empty space after the crumbs
opened the text field, and the field closed again at once. Some test runs
worked and some didn't, which is when the project's rules say to stop
guessing and trace. The field got a `yore.gui.addressFieldDebug` flag, and
the trace said:

```
enter edit {selectAll: true}   50362.0
focus field                    50364.2
exit edit blur                 50368.5
```

Entered, focused, blurred four milliseconds later. The first theory was
that the press itself moved focus, as the toggle button already guards
against with a prevent-default on pointer-down. Copying that guard changed
nothing. Logging every `focusin`/`focusout` in the page showed the real
culprit:

```
focusout CANVAS -> INPUT
focusin  INPUT[Address]
focusout INPUT[Address]
focusin  CANVAS
```

A canvas was taking focus back. Surf's page is a Gecko engine drawing
into a canvas marked `keepFocused()`, the flag games use so a click on the
window's titlebar doesn't take the keyboard away from the game. The DOM
renderer realises it by refocusing the canvas on any `focusin` or press
anywhere in the window. "Anywhere" included a text field the user had
chosen to type in. The old address box was in the same window, so it most
likely lost focus the same way. The fix is one rule in the renderer's
guard: a focus or press whose target is a text-entry control (an `input`
that takes text, a `textarea`, anything `contentEditable`) is left alone.

![Typing "welc" in Surf's address field, with the Welcome to YoreNet bookmark offered below](assets/surf-address-breadcrumbs/surf-typing.png)

Two other runs that "failed" turned out to be the harness. agent-browser's
`keyboard type` commits text without key events, and its `fill` blurred
the field before filling it. Raw CDP `Input.dispatchKeyEvent` and
`dispatchMouseEvent` were the only trustworthy drivers for a focus test.

## In the Toolbox

The first `AddressField` took callbacks: a `crumbs(value)` function, an async
`accept(text)` that answered true or false. That suits TypeScript. Wren
bindings can't express it, since a block can't hand a value back to the
host's question. So the widget moved into the toolkit with the shape every
other control has, state the program sets and events it hears. It has
`value`, `crumbs` (a slash path's parts unless given), `completions`,
`editText` and `placeholder`, plus `onNavigate`, `onInput` and `onSubmit`. A
refusal is just `edit(text)` again. It is its own Wren module,
`gui/address-field`, because adding it to `gui/toolkit` pushed that module 78
lines past its 6000-line budget. In Wrench it sits in the Toolbox under a pin.

![Wrench's designer with an AddressField on Form1 showing / Home / Documents, its Value property set to /Home/Documents](assets/surf-address-breadcrumbs/wrench-designer.png)

## Everyone else's path bar

Once the field existed, a search turned up the apps that had built their own.
Wire's peer-file browser had a row of text links with a `⌂` *character* for
the root. That breaks the project's no-text-glyphs rule, and you couldn't
type in it. Help showed `Toolkit › Widgets › Button` as plain text in a box
styled to look like Filer's path bar. Internals' registry editor printed a
read-only key path above each branch. All three are `AddressField`s now.
Wire's is a `PathField` over the peer's folders. Help's crumbs open a
section's Overview and typing a page title goes there. Internals has a
regedit-style address bar whose crumbs select a branch. Chirp's back-trail
stayed as it was: it is history, not a place you could type.

![Help's Location field: API Reference / Toolkit / toolkit / Classes / Slider](assets/surf-address-breadcrumbs/help-location.png)

![Internals' registry with yore / vnet / enabled as crumbs above the key tree](assets/surf-address-breadcrumbs/internals-registry.png)

Help's first version had a crumb for a section with no Overview page jump to
the first page anywhere under it. Clicking `Toolkit` landed on
`anchoring / Overview`. The Contents tree treats those sections as folders,
not pages, so now their crumbs aren't links either.

## The list that opened upward

The suggestion list in the first screenshots hung *above* the field, over
the titlebar, in Surf and in Filer, and on `main` too. A trace of the
listbox's placement inputs showed `placed.top = anchor.top − height` with
484 pixels free below, which no flip rule allows. The cause was a default,
not a flip: `openListbox` opens above its anchor unless told otherwise,
because its other callers (Buzz's @-mentions, the Run box) sit at the
bottom of a window. The old path bar never said where. Now it asks for
`bottom-start`.

## What's left

Completions come from bookmarks and from the open tabs' histories.
There's no global history yet.

## Lessons

- **Once the buttons left, the widget had no file-specific behaviour.**
  Removing Back/Forward/Up was what made it clear that `PathBar` was a
  generic address field with three answers plugged in.
- **A new way in finds old dead ends.** Crumbs made folder addresses
  one click away, and the gateway had never served a folder. The obvious fix
  (a listing) opened a worse hole. When nothing in a request can be trusted,
  fail closed.
- **"Intermittent" was two bugs and a harness.** One real focus thief,
  plus two driver artifacts that looked just like it. The trace told them
  apart, where reading the code had not.
- **"Keep focus" needs an exception.** A rule that keeps the keyboard
  on a canvas has to give way to a text field the user chose.
