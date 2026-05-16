# Inode refactor — design + plan

Convert the VFS from path-as-identity to inode-as-identity. Paths become
mutable names that resolve to stable ids; every editor app, every open
window, every saved selection holds an inode and is unaffected when its
file gets renamed or moved.

## Why

Path-keyed identity has caused real bugs:

- **Notes loses edits on rename.** Notes keys its `noteWindows` Map and
  its save calls by path captured at open. Rename via Filer / icon
  menu → next save writes to the *old* path → two records, split state.
  *(The current bandaid: vfs.move emits `{ kind: 'move', from, to }` and
  Notes subscribes + remaps. Works for now but every new editor app has
  to remember to wire the subscription.)*
- **Filer needs ancestor-walking recovery** when its folder gets moved.
- **Properties window** needs the same remap dance.
- **Drag-to-trash** + concurrent rename races could lose state.

Inodes fix the class. After the refactor:
- Renaming is just `parent.name → new name` on the inode's record. The
  inode itself never changes, so anyone holding it keeps working.
- "Follow the file" becomes free — no per-app subscriptions, no rewriting
  in-memory paths on the fly.

## Design

### Inode

A stable string id (UUID v4) assigned to every record on first write.
Never mutated, never reused. Listing-mount entries (apps, music, pages)
get synthesized non-persistent ids (`listing:/Music/Foo.mid`) so the
stat API stays uniform — they're path-derived because those entries
have no persistence and can't be renamed anyway.

### userFS schema (v2)

```
db:           'cb-vfs'  (bumped to version 2 in onupgradeneeded)
objectStore:  'files'
  keyPath:    'id'                      (was 'path')
  indexes:
    byParent:     parentId               (was 'parent' on path)
    byParentName: [parentId, name]       (unique)  ← new
```

Record shape:

```js
{
  id,            // UUID — primary key
  parentId,      // UUID of the parent folder, or null for the userFS root
  name,          // last path segment (e.g. 'about.md', 'Notes')
  type,          // 'folder' | 'doc' | 'alias' | 'image' | ...
  modifiedAt,
  // type-specific payload
  body, target, x, y, icon, creator, ...
}
```

Path is derived from a walk: start at the inode, follow `parentId`
upward to the userFS root, prepending `name` at each step. Cached on
the returned entry but never authoritative.

### Root inode

userFS has a single well-known root (`parentId: null`, `name: ''`,
`type: 'folder'`, fixed `id: '__root__'` or similar). Boot ensures it
exists.

### Public API additions

```js
// Existing — unchanged signatures, return shape gains `id`:
vfs.stat(path)                  → { id, type, name, parentId, path, ... }
vfs.list(path)                  → entries[]  (each entry has its `id`)
vfs.read(path)                  → record
vfs.write(path, record)         → record
vfs.move(oldPath, newPath)      → record    (id preserved)
vfs.remove(path)                → void
vfs.mkdir(path)                 → record
vfs.patch(path, partial)        → record

// New — id-keyed alternatives for callers that hold a long-lived ref:
vfs.statById(id)                → entry-with-current-path
vfs.readById(id)                → record
vfs.writeById(id, partial)      → record
vfs.removeById(id)              → void
vfs.pathFor(id)                 → string | null
vfs.subscribe(prefix, fn)       → unchanged
```

Path-based ops resolve to an inode internally, then delegate. Apps that
hold a file across an async boundary should switch to the id-keyed
variants — that's the whole point.

### Subscribe events

Path-based subscriber API stays. Event payload gains `id`:

```js
{ path, id, kind?, from?, to?, fromId?, toId? }
```

`fromId === toId` after a move (same inode, new name). Apps already
subscribed by prefix keep working; richer payload is opt-in.

### Listing mounts

`/Apps`, `/System/*`, `/Music`, `/Pages`, `/Home/Documents/Work` etc.
are synthesized — entries don't persist, can't be renamed by the user,
and don't need stable inodes. We synthesize a deterministic id
(`'listing:' + path`) so callers that expect `entry.id` everywhere
don't have to special-case.

### Migration

One-time pass on `init()` after opening the IDB connection at version 2:

1. If the store still has path-keyed records (version-1 leftovers),
   open a cursor over them.
2. For each record:
   - Assign `id: uuid()`.
   - Derive `parentId` by looking up the parent record's id (build
     a map `path → id` as you go; topo-sort by depth so parents are
     processed first).
   - Drop the `path` and `parent` fields from the record.
   - Put the new record under the new key.
3. Build the byParentName index (IDB handles this automatically once
   the index is declared).
4. Stamp a `cb.vfs-schema = 2` marker in localStorage so subsequent
   boots skip the migration.

Existing user data is preserved. SEED_VERSION is unaffected (it
only governs the desktop seed, not the schema).

## App-side changes

| Surface | Today (path) | After (id) |
|---|---|---|
| Notes' `noteWindows` map | keyed by path | keyed by id |
| Notes' `flushSave` | `vfsWrite(entry.path, ...)` | `vfsWriteById(entry.id, ...)` |
| Notes' window `title` attr | path string | id (for find-by-title); display name comes from `pathFor(id)` on render |
| Filer's `_filerCurrentPath` | string | `_filerCurrentId` (string) |
| Filer's `findFilerForPath` | walks by path string | walks by id — paths can change underneath |
| Filer's recovery | walks ancestors when path stat fails | only triggers on `statById` returning null (truly deleted) |
| Properties window | tracks `currentPath`, follows move events | tracks `currentId`, no remap needed |
| Drag-to-trash | `moveToTrash(path)` | `moveToTrashById(id)` |
| Desktop icon position persistence | `patch(path, {x,y})` | `patchById(id, {x,y})` |
| icon-menu rename | `vfsMove(oldPath, parent + '/' + newName)` | `renameById(id, newName)` — no path math at call site |
| File-opener | takes an entry (has both path + id) | unchanged externally; uses id where possible internally |
| file-creator | writes a new record at a path | writes via parent id + name |

### "Editor knows when its file is renamed"

After the refactor, this is automatic: the editor holds the id, the
window's titlebar derives its label from `vfs.pathFor(id)` whenever it
renders. A `vfs.subscribe('/', evt => ...)` re-render hook in
`cb-window` (or per-app boilerplate) keeps the label fresh — but the
state itself doesn't need to change.

Concrete contract: each editor app that opens a writable file:

1. Resolves the entry at open time: `const { id } = await vfs.stat(path)`.
2. Stores `id` on its window/entry record.
3. Saves via `vfs.writeById(id, ...)`.
4. On any `vfs.subscribe('/')` event whose `evt.id === thisId`, re-render
   the window's titlebar label from `vfs.pathFor(id)`.

A tiny helper module (`js/follow-by-id.js`) wraps that pattern so
Notes / Paint / future editors just call:

```js
followFileById(win, id, { onLabel: (name) => updateTitle(name), onDelete: () => closeWindow(win) });
```

### "Info window updates to reflect changes"

Same pattern: Properties tracks `currentId`. On any change event whose
`id === currentId`, re-fetch + repaint. On `statById` returning null,
close.

This is what the current bandaid does for path; switching to id makes
it trivially robust to renames AND avoids the "path startsWith" guard
gymnastics.

## Implementation order

Each step is independently runnable and committable.

1. **userFS schema bump + migration.** Land the v2 schema, write the
   one-time migration. All existing path-based ops still work because
   the dispatcher resolves paths internally. `stat()` results gain an
   `id` field; nobody uses it yet.
2. **Expose id-keyed ops** on the public facade: `statById`,
   `readById`, `writeById`, `patchById`, `removeById`, `pathFor`,
   `moveToTrashById`. Document the contract.
3. **Subscribe payload gains `id` / `fromId` / `toId`.** Existing
   subscribers ignore the new fields.
4. **Notes → id-keyed.** Re-key `noteWindows` by id. Save via
   `writeById`. Drop the current move-event subscription (no longer
   needed). Add a `followFileById` helper so other editors can opt in
   uniformly.
5. **Filer → id-keyed.** Track `_filerCurrentId`. `findFilerForPath`
   becomes `findFilerForId` (path-based opens resolve once, then walk
   by id). Recovery only fires on real deletion.
6. **Properties window → id-keyed.** Drop the path-startsWith guard
   and the move-event remap; use the id directly.
7. **icon-menu rename → `renameById(id, newName)`.** No more path
   arithmetic at the call site.
8. **file-creator → id-keyed.** Writes via `parentId + name`.
   `uniqueName` becomes a function of `parentId` instead of
   `parentPath`.
9. **Drag-to-trash → id-keyed.** Same.
10. **Desktop icon position persistence → id-keyed.** `patchById(id,
    {x,y})` after drag-drop. The desktop's rerender already walks the
    list each time so paths in the renderer don't need stable refs.
11. **Cleanup:** delete the `kind: 'move'` bandaid handlers in Notes,
    Filer, Properties since the id-keyed path makes them no-ops.

## Out of scope

- Cross-mount move (still EXDEV). Inode model doesn't change that.
- Multiple users / permissions.
- Inode-keyed listing-mount entries with real persistence. Apps and
  manifests stay derived from their source files.
- Hard links (one inode reachable via multiple names). Not needed.

## Risk + cost

- **Touch-everything refactor.** ~300–400 lines across vfs, Notes,
  Filer, Properties, icon-menu, file-creator, desktop renderer.
- **One-time migration on existing IDB data.** Has to work first try
  or users lose their notes / desktop layout. Bake it behind a
  schema-version check + a try/catch that leaves the old store intact
  on failure.
- **Subscribe event payload grows.** Backward compatible (new fields
  are additive) but worth noting for any subscriber that does shallow
  equality on the event object.

## Open questions

- Should `vfs.stat(path)` cache the path → id mapping, or always walk?
  Walking is O(depth); cache complicates invalidation on rename.
  Decision: cache, invalidate the entire cache on every move. Cheap.
- Listing-mount synthesized ids: should they be `'listing:<path>'`
  literally, or a stable hash? Literal is simpler and aids debugging.
- Where does `followFileById` live — a new module, or inline in each
  editor? New module if more than two editors adopt it.
