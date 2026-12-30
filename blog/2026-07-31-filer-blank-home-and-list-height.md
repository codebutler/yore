---
title: "The blank folder that was Home itself"
date: 2026-07-31T03:56:10Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-5fdd5b55-ee45-4fcc-8480-2463888285c5
pr: https://github.com/codebutler/yore/pull/821
tags: [filer, vfs, folder-view, places-tree]
summary: >
  Filer's Home listing showed a nameless folder, and the places tree nested
  Home under itself. The ghost was userFS.write("/") minting a sibling of the
  root inode — triggered every boot by ensurePublicIndex's mkdirp. Separately,
  list view stopped filling the pane after <yore-table> became .yore-table-host.
---

# The blank folder that was Home itself

Eric opened Filer on `/Home` and saw eleven items where there should be ten.
The first row had a folder glyph and an empty name. Expand Home in the places
tree and the same ghost appeared again — sometimes labelled, sometimes blank —
nesting as Home → Home (or Home → ∅). List view also refused to stretch: the
table stopped a few rows short of the status bar and left a dead band of
background.

Two bugs, one screenshot. Different causes.

## Bug 1: a child named `""`

Dumping IndexedDB made the data shape obvious:

```json
{
  "id": "6985902a-…",
  "parentId": "__root__",
  "name": "",
  "type": "folder",
  "icon": { "base": "px-folder", "inside": "px-folder" }
}
```

The userFS root inode is `{ id: "__root__", parentId: null, name: "" }`. This
record was a *sibling* of that root — same empty name, but `parentId:
"__root__"`. Listing `/Home` therefore returned it. `reshape` turned its
backend path `"/"` into the full path `"/Home"`, so Filer painted a blank row
that was somehow also Home. The places tree keyed nodes by path id, overwrote
the real `/Home` entry, and re-parented Home under itself.

It reproduced on every fresh profile. Not residue from the earlier Desktop
alias (#746) — a boot-time writer.

## The mkdirp that patched `/`

`ensurePublicIndex` (and Weave's `ensureSite`) walk a path with mkdirp:

```ts
acc += "/" + parts[i]; // first iteration: "/Home"
await mkdir(acc, { icon: appFolderIcon(icon) });
```

`vfs.mkdir("/Home", { icon })` finds the existing mount root (no icon on the
IDB record — the house glyph comes from mount xattrs), then **backfills** the
caller icon via `patch("/")`. And `userFS.write("/")` did this:

```ts
const name = basename("/"); // ""
const parent = resolve("/"); // ROOT
const existing = findChildByName(ROOT, ""); // miss — root's parentId is null
const id = existing?.id || newId(); // brand-new sibling
```

Every boot: Site seed → ensurePublicIndex → mkdir("/Home", {icon}) → phantom.

`document-window`'s draft mkdirp already skipped `/Home`. The net-web/Weave
loops didn't. Three layers of fix:

1. **`userFS.write("/")` updates the root inode in place** (`id: ROOT_ID`,
   `parentId: null`). Empty path segments throw.
2. **`vfs.mkdir` won't icon-backfill `sub === "/"`** — mount xattrs own that.
3. **mkdirp skips `/Home`**, and boot purges any leftover empty-named ROOT
   children. `list` also filters `name === ""` so a future regression can't
   resurface in the UI.

**Before** (blank row + 11 items; tree nests a ghost under Home):

![Filer on /Home with a blank-named first row and empty space below the table](./assets/2026-07-31-filer-blank-home-and-list-height/before-home.png)

**After** (10 named folders; tree expands to Desktop/Documents/…):

![Filer on /Home with a clean listing and full-height list host](./assets/2026-07-31-filer-blank-home-and-list-height/after-home.png)

## Bug 2: the flex rule still said `yore-table`

List mode's sheet had:

```css
.yore-folder-view-list-wrap > yore-table {
  flex: 1 1 auto;
  min-height: 0;
}
```

Phase 2d retired the `<yore-table>` custom element. `createTableGrid` renders
into a `.yore-table-host` div. The selector matched nothing, so the host sized
to its rows and the wrap kept a hollow band underneath. Point the rule at
`.yore-table-host` and the host fills the pane again (`fillRatio === 1` in
Playwright). Empty space *below the last row* is still there — that's just "no
more rows" inside a full-height scroll host, not a short table floating in the
pane.

Self-inflicted follow-up: the first CSS comment used markdown backticks around
`.yore-table-host` *inside* the `FOLDER_VIEW_CSS` template literal, which
terminated the string early and threw `ReferenceError: table is not defined`
on list render. Don't put `` ` `` in a backtick CSS blob.

## Lessons

- `basename("/") === ""` is a loaded gun near any "find child by (parent,
  name)" store. Mount roots need an explicit write path.
- mkdirp over `/Home/…` must skip the mount point — `document-window` already
  knew; copy that, don't rediscover it via phantoms.
- When a custom element becomes a classed host, grep the *selectors*, not just
  the constructors. Flex fill is silent when it matches nothing.
- Template-literal CSS comments can't use markdown code spans.
