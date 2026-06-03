# Desktop icon HTML5 DnD — port plan (#53)

Eric: desktop icon drag must be native HTML5 DnD like v1 → reposition + drag-to-Filer-folder
+ drag-OUT-of-browser + external-files-drop-IN. **Full v1 parity** (Eric, 2026-06-03).

Foundation already in place: renderer `wireEvent` now preventDefaults dragover (on accept)
+ drop (always) — `124288a3`. So HTML5 `drop` fires.

## SES boundary rule (critical)
A `File`/`Blob` prototype chain reaches the host realm → escape vector. **File objects must
NOT cross into the compartment.** External import + drag-out URL prep run HOST-side; the
compartment gets inert descriptors `{name,type,size}` + host-executed `importTo(dest)`, and
a host-prepped `DownloadURL` string.

## v1 reference (legacy/)
- mime: `application/x-grid-path` = `\n`-joined VFS paths (multi); `DownloadURL` = `<mime>:<name>:<bloburl>` (Chromium).
- `legacy/desktop/icon-drag.js`: reposition — dragstart grabs offset; dragend, if uncaught
  (dropEffect "none") + not cancelled (clientX/Y≠0), computes `right = innerWidth - clientX +
  grabOffset - w`, `top = clientY - grabOffsetY`, snap 40px grid, clamp, persist. Multi = delta.
- `legacy/drop-targets.js`: `makeFolderDropTarget(el,onDrop,{accept,dropEffect,onExternalDrop})`;
  `readDragPaths(dt)=dt.getData(DRAG_TYPE).split("\n")`. Drag-out: prep blob URL on pointerenter,
  `setData("DownloadURL", "mime:name:url")` on dragstart, revoke after 60s on dragend.
- `legacy/drop-action.js` `dropOnFolder(src,destFolder)`: validate (no self/same-folder/into-self/
  read-only) → dst = folder+"/"+name → uniqueName on collision → vfsMove (copy fallback on EXDEV/EROFS).
- `legacy/external-drop.js`: `dataTransferHasFiles(dt)` (types includes "Files"); `extractDropFiles(dt)`
  (item.getAsFile sync); `importDropFilesInto(files,dest)` — magic-sniff → record {txt|image|music|movie|file}
  → vfsWrite. ~260 lines, HOST realm.
- `legacy/desktop/index.js`: icon dragstart sets DRAG_TYPE=path (built-ins none) + DownloadURL; folder/Trash
  drop targets; doc-level desktop dragover/drop → internal reposition (skip already-on-desktop) | external import.

## v2 current state
- `js/chrome/desktop/index.tsx`: pointer-based (`beginDrag`) reposition in `wireIconDrag`; icons NOT
  draggable; `data-desktop-icon`, onPointerDown→selection+drag, Trash drop via beginDrag onEnd rect-hit.
  Positions: `iconPositions` map + `iconPosSignals` reactive; persist via `spec.persistPosition`.
- `js/ui/types.ts`: `DragPayload` (string-only; note re future `files` accessor); `DragHandlers`
  onDragStart/onDragEnd/onDragOver/onDrop/onDragLeave. `onDragEnd` is `() => void` (no payload).
- `js/runtime/renderer/primitives-impl.ts`: `projectDragPayload(dt,onAccept)`; dragend projects nothing.
- FolderView (`js/runtime/renderer/widgets/folder-view.tsx`): tiles `data-path`/`data-type`, NO drop wiring.
- `pc-os/vfs`: move/write/mkdir/readBlob/stat/patch/moveToTrash/isWritablePath/copy/uniqueName? (verify).

## Stages (commit + verify each)
1. **Desktop icon HTML5 reposition + Trash** — DesktopIcon `draggable`, onDragStart(setData DRAG_TYPE=path,
   dim), onDragEnd({x,y,dropEffect}) repositions if uncaught (port v1 math). Trash onDragOver(move)+onDrop
   (moveToTrash dragged path). Renderer: project `{x,y,dropEffect}` to onDragEnd (type change is widening —
   existing `()=>void` handlers still satisfy). Drop beginDrag for reposition; keep onPointerDown selection +
   marquee. VERIFY headless: reposition + Trash.
2. **Filer folder-drop** — FolderView folder tiles (+ Filer places/path) become drop targets: onDragOver
   (accept DRAG_TYPE→move) + onDrop → `dropOnFolder` (host helper or pc-os/vfs.moveInto). VERIFY headless:
   drag desktop icon onto a Filer folder → file moves.
3. **Drag-OUT (DownloadURL)** — pc-os/vfs `downloadDescriptor(path):Promise<string>` (host: readBlob →
   createObjectURL → "mime:name:url", revoke later). Desktop prepares on pointerenter, setData on dragstart.
   WIRING verifiable; actual OS export = Eric on preview.
4. **External drop-IN** — DragPayload `files: {name,type,size}[]` (inert descriptors, host reads dt.items
   sync) + `importFilesTo(dest):Promise<string[]>` (host runs ported external-drop classify+write). Desktop
   doc-level drop: external → importFilesTo("/Home/Desktop") + patch positions. SES escape-e2e for the new
   accessor (File stays host-side). Synthetic-File test headless; real OS drop = Eric on preview.

Done = all 4; drag-out + drop-in flagged for Eric's preview verification (unverifiable headless).
