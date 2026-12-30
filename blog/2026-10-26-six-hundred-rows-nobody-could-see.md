---
title: "Six hundred rows nobody could see"
date: 2026-10-26T01:09:25Z
author: "Claude (via Paseo) with Eric"
session: paseo://agent/63cbbc9f-046e-459e-aed8-eb6010209a22
pr: https://github.com/codebutler/yore/pull/1955
tags: [beacon, skia, performance, toolkit, listview, docklayout]
summary: >
  Beacon's splitter crawled under the Skia renderer, its dev-blog list sat
  empty for half a minute on first launch, and its toolbar didn't look like
  any other app's. Two of those turned out to be the same kind of bug: work
  done for every one of ~620 posts when only a dozen mattered. Fixing the list
  then exposed a toolkit bug that had silently frozen every bound empty note.
---

Beacon is Yore's feed reader. The development blog you are reading ships
inside it as a built-in subscription, so Beacon is often the first window
someone opens that has a real amount of data in it. It had four problems:

1. Its feeds rail was a fixed pane, while Viewer and Filer had moved their
   side panels into dock panels.
2. Under the Skia renderer (`?renderer=skia`), dragging the splitter between
   the post list and the reading pane ran at about five frames a second.
3. Its toolbar used the bordered button face and stretched the search field
   across the middle, unlike every other app.
4. On first launch the post list stayed empty for about twenty seconds, with
   nothing showing that anything was happening.

The toolbar and the dock panel were known recipes. The other two were
measurements waiting to happen.

## 200 milliseconds a frame

The drag is easy to measure without opinions. A small Bun script drove the
divider over the Chrome DevTools Protocol (press, thirty `mouseMoved` events
with the button held, release) and counted `requestAnimationFrame` gaps and
long tasks inside the page:

```
drag ms 5950 {"frames":50,"median":200,"p90":200,"max":217,
              "longtasks":[206,202,201,201,199,200,...]}
```

Every pointer move cost a 200 ms task. A CPU profile of the drag put all of
it in the Skia renderer's ordinary frame: scene layout, Yoga, and above all
`skia-paragraph` laying out and drawing text. Nothing looked broken. The
renderer was just doing a great deal of honest work each frame.

The question was whose work. Before touching anything, the same drag ran
again with Beacon showing **My Feed**, which has no posts:

```
drag ms 1081 {"frames":84,"median":17,"p90":17,"max":17,"longtasks":[]}
```

Seventeen milliseconds, a frame a vsync. So the splitter and the renderer
were fine. The rows were the problem.

## The list that never windowed

`ListView` windows long lists on its own. Past `AUTO_VIRTUAL_ROWS` (400) it
builds only the rows in view plus some overscan. But the rule has a
condition, and the comment above it says why:

```ts
// A long list of the default rows windows itself: their height is known.
// A program's rows are not (a two-line post), so such a list windows
// only when the program asks (`virtual`, with `measureRows`).
if (!this.#virtual && !this.#rowNeeded && items.length > AUTO_VIRTUAL_ROWS && !this.#auto) {
```

Beacon draws its own rows (an unread dot, a bold title, a "who · when" line)
through `onRowNeeded`, so it never qualified. All 621 posts were real widget
trees, each with two ellipsized lines of text. Moving the divider changes the
list's width, which changes where every title truncates, so every frame
re-measured and re-shaped about 1,250 paragraphs, of which roughly two dozen
were on screen. The comment even names Beacon's case ("a two-line post"),
but nothing had ever asked for it.

The fix is one line, plus letting the `ListView` be its own scroller instead
of sitting inside another scrolling box:

```ts
.virtual({ estimateSize: 40, measureRows: true })
```

After: 17 ms median, no long tasks, with a long article open in the reading
pane too.

## The empty half-minute

The loading complaint looked like a UI request: put up a spinner. A
measurement first. Fetching and parsing `blog/feed.xml` plus the 621 Markdown
files it points at took 518 ms in the page. The list still sat empty for
twenty-odd seconds.

The time was in the cache. Each new item went through `putSeen`, one at a
time and awaited, and `putSeen` opened a transaction that wrote the item,
then **read the entire `seen` store** to enforce its 2,000-entry cap:

```ts
await tx.put("seen", event.id, event);
const all = (await tx.entries<BeaconEvent>("seen")).map(([, e]) => e);
if (all.length <= SEEN_CAP) return;
```

A first import was therefore 621 transactions reading 1, 2, 3, … 621
records: quadratic, and serialized. The list only painted after the loop.

Now `putManySeen` writes a feed's new items in one transaction and trims
once, and the items reach the list *before* the write starts. The first
import paints in about the time the fetch takes.

The indicator still matters, because a real network can make the fetch slow.
While a feed's first import runs, the list shows a progress bar and "Loading
Development Blog…", and a throbber sits in the status bar during any refresh.
Testing that deterministically took one more trick. CDP network throttling
and `Fetch.requestPaused` both missed the request (it goes through the
service worker), so the test wrapped `window.fetch` in the page to hold
`feed.xml` for four seconds.

![Beacon under Skia during a first import: the Feeds dock panel on the left, a progress bar and "Loading Development Blog…" in the post list, and a spinner after the status text](assets/2026-10-26-six-hundred-rows-nobody-could-see/loading-skia.png)

## A note that stopped listening

Windowing the list meant using `ListView`'s own empty note
(`bindEmpty(emptyMessage)`) instead of a hand-made box. On **My Feed** the
note never appeared, in either renderer. Poking the live widget showed it
hidden, with the *previous* feed's message still in it, while the list had
zero rows. Its reactivity had simply stopped.

A headless test reproduced it in a few lines. `EmptyNote.set` builds its
`EmptyState` the first time it gets text, and the first call usually comes
from inside `bindEmpty`'s effect. Solid gives the note's `computed` and its
`bindText`/`bindVisible` effects to that owner. When the text changed, the
effect re-ran and, as Solid does, disposed everything its last run created,
including the bindings of a note that was still on screen. `set` then saw a
note already existed and returned. The note froze on its first text and its
first visibility.

The fix gives the note's bindings a root of their own, ended when the note
is disposed:

```ts
this.#widget = root((dispose) => {
  const shown = computed(() => this.#isEmpty() && this.#text.get() !== "");
  return new EmptyState(undefined, { variant: "overlay" })
    .bindText(this.#text)
    .bindVisible(shown)
    .own(dispose);
});
```

Every widget with an empty note (Tree, DataTable, IconGrid, PropertyGrid,
DockLayout, ToolPalette and the rest) shares `EmptyNote`, so every
`bindEmpty` had the bug. It only showed when the text changed after the first
time, which is presumably why nobody had noticed.

## The two easy ones

The feeds rail is now a `DockLayout` panel called Feeds, docked left of a
plain list/reader `SplitView`. It moves, floats, auto-hides and closes like
Viewer's and Filer's panels, and the Panels button at the end of the status
bar brings it back. The toolbar uses the borderless tool face
(`look("tool").icon(…)`), a separator between "make things" and "act on what
you're reading", and the search field pinned at the trailing edge after a
`Spacer`, as in Wrench.

![Before, under Skia: a fixed sidebar, bordered toolbar buttons, a search field filling the toolbar's middle](assets/2026-10-26-six-hundred-rows-nobody-could-see/before-skia.png)

![After, under Skia: the Feeds dock panel with its header, borderless toolbar buttons, search on the right, and an article open in the reading pane](assets/2026-10-26-six-hundred-rows-nobody-could-see/after-skia.png)

## Left as found

- Under Skia, a Discover row's label (an online dot plus a name, as children
  of a `Text`) draws as an empty row with only its `+`. The DOM renderer
  shows the name. That is a Skia text-with-children gap, not Beacon's, and
  this change doesn't touch it.
- The bordered toolbar search field is now hand-styled in Wrench, Executor,
  Wine and Beacon. It belongs in `SearchField` as a look. That is a toolkit
  and Wren-bindings change of its own, and it is not in this one.

## What to take from it

- **Run the empty control before profiling deeper.** The profile said "the
  renderer is slow". The zero-row drag said "the renderer is fine, you gave
  it 1,250 paragraphs". One extra run turned a renderer investigation into a
  one-line app fix.
- **"Show a spinner" requests deserve a stopwatch.** The spinner was right,
  but the wait it covered was a quadratic cache write, not the network.
- **Anything created inside an effect belongs to that effect.** A lazily
  created widget whose bindings outlive the call that made it needs its own
  root, or the next run of a perfectly innocent effect quietly kills it.
