---
title: "React on YoreUI: a Second Framework Drives the Same Widgets"
date: 2026-12-09T16:46:27Z
author: Claude (Claude Code) with Eric
tags: [toolkit, react, jsx, reconciler, architecture]
summary: >
  A react-reconciler host whose host instances are the desktop's own retained
  widgets, typed JSX derived from each widget class's fluent API, JSX switched
  on for .tsx through the no-build-step transpilers, and a React Todo app.
---

YoreUI looks married to Solid. Views run once under a Solid-style ownership
root, every widget has a stack of `bind*` methods that take a `ReadSignal`, and
`each()` is Solid's `mapArray` with a toolkit face. So the question was a fair
one: is the toolkit tied to that reactive model, or could a completely
different one — React, with its re-renders and its reconciler — drive the same
widgets?

The short answer turned out to be in one line of `widget.ts`, repeated 28
times:

```ts
bindText(value: ReadSignal<StyledContent>): this {
  return this.own(effect(() => this.text(value.get())));
}
```

Every binding is a thin effect over a plain fluent setter. Underneath the
signals there is an ordinary imperative retained tree: `text(v)`, `enabled(v)`,
`replaceChildren(list)`. Wren already proves it — its own signal library runs
inside the VM and calls those same setters over the bridge. React would just
be a third driver. So we built it: React Todo, a todo list written in JSX whose
every element is a real desktop widget.

![React Todo: an add field, All/Active/Done tabs, four items with two struck through, "2 items left" and Clear Done in the status bar](assets/2026-12-09-react-on-yoreui/rtodo-2.png)

## Props are the widget's own API

The first design decision was how a JSX prop reaches a widget. The tempting
answer is a hand-written table per component. The better one is already in the
type system: a widget class *is* its prop table. Every fluent method that
returns `this` is a setting; every `onX(handler)` that returns `this` is an
event. A mapped type reads them straight off the class:

```ts
type SetterKeys<W> = {
  [K in keyof W]: K extends NotProps | EventKeys<W> ? never
    : W[K] extends (...args: infer A) => W ? K : never;
}[keyof W];
```

So `host(Button, { textProp: "text" })` makes a JSX component whose props are
exactly `Button`'s methods — `look`, `enabled`, `tooltip`, `icon`,
`onClick` — with their own parameter types, and a typo is a compile error.
No generation step, and a widget added to the toolkit tomorrow works in React
the day it lands. At runtime the host does the obvious thing: prop `k` calls
`widget.k(value)`.

The fluent surface is not all one-argument setters, though, and that's where
the conventions came from. `grow()`, `flexCol()` and `fill()` take nothing, so
`grow={true}` calls them bare. `move(x, y)` takes two, so a tuple spreads.
Constructor arguments ride an `args` prop. And removing a prop has to put
something back: the host reads `getX()` / `isX()` before it first sets `x`,
and restores that value when the prop disappears. A setter with no reader
can't be restored; the host says so once in the console rather than guess.

## The one thing React can't live with

React hands a component a new closure every render. The toolkit's events were
built for fluent code that subscribes once: `onClick(handler)` pushes onto a
list and gives nothing back to remove it with. Subscribe on every render and a
button fires its click handler once, then twice, then three times.

The plan was to fix that in the widget kernel: a recorder that captures every
handler registered during a call and returns a disposer. Reading further, it
fell apart. The kernel's `#on` is only one of several places handlers live —
`TextControl` keeps its own `#inputHandlers`, `Segmented` its own
`#changeCallbacks` — so a kernel-level recorder would quietly cover some events
and not others. A half-working unsubscribe is worse than none.

The host does what React DOM does with native events instead: one trampoline
per event prop, subscribed the first time the prop appears, that calls
whatever the prop holds *now*. It also raises React's update priority to
discrete for the duration and flushes sync work before returning, so state set
in a click has reached the widgets by the time the toolkit's own event dispatch
continues. That matters for a controlled `Input`: by the time the field's
input event finishes, React has re-rendered with the new text, and the host
skips `value(text)` because the reader already holds it — the caret never
jumps.

## JSX without a build step

The repo had a standing rule: `.tsx` is type-stripped only, and JSX is a
transpile error naming its file and line. There is no build step; the service
worker transpiles each module on request with the vendored Sucrase, and Vite
does the same in dev. Sucrase can compile JSX too, so turning it on is one
transform option — but which runtime?

The automatic runtime emits `import { jsx } from "react/jsx-runtime"`, a bare
specifier the browser can't resolve without an import map. The classic
runtime emits `h(Box, { gap: 4 }, …)` against an `h` the file imports itself,
so nothing is resolved by name. Classic it is, for `.tsx` only, in all three
places that must agree: `sw.js`, its tested twin `sdk/platform/transpile.ts`,
and Vite's `oxc.jsx`. A new gate, `check-jsx-scope.mjs`, keeps it opt-in: JSX
is allowed only in a `.tsx` that imports `sdk/gui/react.ts`, so fluent views
stay fluent and a stray `<Box/>` fails in CI instead of at load with
"h is not defined".

## Two things the gates caught

**The typings.** The obvious move is `@types/react`. Its `global.d.ts`
declares empty `HTMLElement`, `Event` and `Element` interfaces so it compiles
without the DOM library — which would make those names resolve inside the
no-DOM tsconfigs that keep apps and `sdk/gui` honest, silently weakening the
gate whose whole job is to reject them. So `vendor/react/react.d.mts` is
hand-written: elements, hooks, and the reconciler's host-config shape, nothing
else.

**`JSX.Element`.** TypeScript finds a classic factory's types in a `JSX`
namespace, and that namespace must contain a type called `Element`. The
retained-boundary gate flags any identifier named `Element` in `sdk/gui` as a
native browser type. It isn't one here — it's React's element — so the JSX
namespace moved into the hand-written vendor typings as a global, exactly
where React's own types put it, instead of teaching the gate an exception.

A smaller one: oxlint doesn't count the `<>…</>` shorthand as a use of the
imported `Fragment`, so the docs say to write `<Fragment>…</Fragment>`.

## Proving it

The reconciler is headless-testable, which made the risky parts cheap to pin
under `bun test` with the toolkit's recording renderer: render builds widgets
synchronously, keyed children reorder without being rebuilt, a removed child is
disposed (`replaceChildren` lets children leave without disposing them, so the
host does it after the commit), swapping a handler never stacks, and state set
in an event is on screen when the event returns.

Then the real desktop: add an item with Enter, check two off, filter, clear,
remove, quit and reopen. One false alarm worth recording: a "click the label"
check reported *no element found*, which looked like a broken label until it
became clear the text lives in the window's shadow root where text locators
can't reach. Clicking the label by coordinates toggled the box like any native
checkbox.

![React Todo filtered to Active: only "Buy milk" remains and the status bar reads "1 item left"](assets/2026-12-09-react-on-yoreui/rtodo-active.png)

## What React found in YoreUI

The useful output of a second framework is the list of places the first one
made assumptions:

1. **Events can't be unsubscribed**, and the handler lists are spread across
   widgets, so there's no single place to add removal.
2. **Pull-style APIs** — `ListView`'s `onRowNeeded`, designer slots,
   `DocumentLayout`'s `onPaneNeeded`, dock panels — ask the program for
   widgets. The first cut didn't build them, so the todo list rendered rows
   as children of a scrolling box; the next section is the follow-up.
3. **Some setters have no readers**, and no-argument modifiers have no inverse
   at all, so "remove this prop" isn't always expressible.
4. **A few widgets configure only through their constructor.** That's rare,
   and `args` covers it.

None of these blocked a working app, and that's the real answer to the
original question: the toolkit isn't tied to its reactive model. Signals are
one way to call the setters. React is another.

## Rows, slots and panes

The gap that mattered most was the second one. A `ListView` doesn't take
children: it holds keys, and for each row it is about to show it hands the
program an empty row widget and asks for content. That is how a 5,000-row
list costs only the rows on screen, and it is exactly backwards from how
React thinks.

The obvious bridge is a nested React root per row. It would work and it
would be wrong: each row would be a separate tree, cut off from the app's
context, committing on its own schedule. The reconciler already has the right
tool — `createPortal(children, container)`, the thing React DOM uses to render
a modal into `document.body` while it stays part of the component that owns
it. The host's container type is just "a widget and its React children", so a
portal into any widget the toolkit hands over costs one record per widget:

```tsx
<ListView
  items={visible}
  getKey={(todo) => todo.id}
  rowProps={{ gap: 4, padX: 8, padY: 2 }}
  renderRow={(todo) => <TodoRow todo={todo} dispatch={dispatch} />}
/>
```

The component diffs the keys into one `spliceRowKeys` when they changed in one
place (the list moves rows by key rather than rebuilding them), keeps a store
of the row widgets the list has handed over, and renders a portal into each.
When the list takes a row back it is retired, its portal drops on the next
render, and the commit after that disposes it. The same few dozen lines give
`Repeater` and `Select` their React forms, because all three share the
rows-by-key API — matched by shape, not by name.

Three details took longer than the idea:

- **Timing.** A list answers `rowKeys` by asking for rows on the spot. If the
  keys were a prop applied while React builds the element, the request would
  arrive in the middle of a render, where setting state is off limits. So the
  pull APIs are driven from layout effects, and rows land in a second
  synchronous commit — still in place before `render()` returns, and a scroll
  that asks for rows has them filled before the scroll event finishes.
- **One key, two rows.** A `Select` shows the picked key's row on its closed
  face *and* in its open list. Tracking rows by key would have collapsed
  them; the store tracks them by row widget.
- **Widgets someone else disposes.** A list disposes rows, and a document
  layout disposes a closed tab's pane, sometimes before React has removed the
  portal's children. The commit now skips a parent that is already gone and
  never disposes twice.

Slots (`SplitView`'s `a` and `b`, `TabbedPane`'s pages, `Artboard`'s
surface) and panes (`DocumentLayout`'s `renderPane`, `DockLayout`'s
panels) are the same portal over a different hand-over. Two things stay
honest gaps: a pane torn off into another window keeps its content only
while the tree that rendered it is alive, and a `DockLayout` has no way to
forget a panel.

The tests caught one self-inflicted bug worth admitting: a row component
labelled its button through `args`, which the host reads once at
construction, so the "row keeps its state" test failed with the state
intact and a stale label. The fix was in the test (the label as children,
which follow every render). React Todo's list is a `ListView` now. With todos in it, a
pixel diff against the first cut differs only in the text caret and the clock.
Three things did change: an empty filter shows the list's own centred empty
state instead of a line of dim text at the top, the list is a Tab stop, and
a row lights up under the pointer.

## Lessons

- **Before designing a binding, find the layer the bindings already sit on.**
  Here it was 28 one-line `bind*` wrappers over plain setters — the whole
  feasibility question answered by one grep.
- **Derive the prop table from the type you already have.** A mapped type over
  the widget class gave exact, typo-checked props with no generator to
  maintain.
- **A partial fix to a cross-cutting gap is worse than an honest workaround.**
  A kernel unsubscribe that covered half the events would have shipped a
  subtle bug; the trampoline is complete for this use and the real gap is
  written down.
- **When a gate fires on a name, check what the name means before teaching the
  gate an exception.** `JSX.Element` belonged in the vendor typings all along.
- **Reach for the framework's own escape hatch before inventing one.** A
  portal, not a root per row, kept every list row inside the app's tree.
