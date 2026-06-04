# `js/platform/dom/` is the contract, implemented — 1:1

**`js/platform/dom/` matches `js/platform/contract/` 1:1.** Each `dom/` file has ONE
export: an object/class implementing exactly one contract interface (the DOM backend
for that port). There is nothing else in `dom/` — no per-feature files, no
menu/dialog/sheet/toast/popover files.

```
contract/renderer.ts   (Renderer)       →  dom/renderer.ts   (the Renderer impl)
contract/windowing.ts  (WindowingHost)  →  dom/windowing.ts  (the WindowingHost impl)
contract/input.ts      (InputHost)      →  dom/input.ts      (the InputHost impl)
contract/projection.ts (Projection)     →  dom/projection.ts (the Projection impl)
contract/index.ts      (Platform)       →  dom/index.ts      (provideDomPlatform)
```

The contract holds only **genuine backend ports** — the host capabilities the
agnostic layer cannot implement itself:
- **Renderer** — turn an inert spec into nodes + mount it (`realize`, `mountWidget`,
  `mountInBody`, `mountWindowHost`), `measure(el) → rect`, the leaf node-ops, emotion
  injection.
- **WindowingHost** — the `key → el` registry + geometry / z / measure / attach-as-sheet
  / scrim + the document drag listeners.
- **InputHost** — the pointer / keyboard / viewport listeners.
- **Projection** — host-object → inert sanitizers (`Event`, `DataTransfer`, canvas ctx).

`DialogHost`, `MenuHost`, and `OverlayHost` are NOT ports — a menu/dialog/toast is a
window, i.e. a composition over the ports above. They are removed from the contract;
their **appearance** is an inert spec in `js/ui` (`Menu` + recipe, `DialogWindow`,
`Toast`), their **behavior** is agnostic policy in `js/runtime` (`MenuController`,
`MenuNav`, `DialogController`, placement, safe-zone, dismiss), and their **DOM** is the
Renderer + WindowingHost ports + the inert-spec event handlers `realize()` wires.
(VisualHost is borderline — keep it as a port only if a wallpaper/saver canvas mount
genuinely can't be expressed as a Renderer composition; otherwise fold it too.)

A `dom/` file's internal helpers (applyElementSpec, emotion, the Window/list-view DOM
wiring) are PRIVATE to its impl — not separate public exports. The public shape of
`dom/` is exactly the contract.

## Work to reach it

1. **Window caps** — `mountWindowHost` (shared by `boot.mountAppWindow` + dialogs) +
   `measure(key) → rect` on the WindowingHost.
2. **Dialog** → delete `dialog-host.tsx`: `openDialog` is `js/runtime` policy
   composing `mountWindowHost` + the `DialogWindow` spec + `DialogController` + the
   `captureKeyboard` seam + an `autofocus` attr; remove `DialogHost` from the contract.
3. **Sheet** → delete `sheet-host.ts`: "attach window A as a sheet of B" becomes a
   WindowingHost capability; the tween math → `js/shared`.
4. **Menu** → delete `menu-surface.tsx` + `menu-host.tsx`: the open-path is
   `js/runtime` policy composing the inert `Menu` spec (rows carry their handlers) +
   `mountWindowHost` + `measure` + `computePlacement` + `popupZ` + `MenuController` /
   `MenuNav` + the popup-registry; remove `MenuHost` from the contract.
5. **Purge concept leaks** — no product noun in `contract/` or `dom/`:
   `minimizeToTaskbar`/`restoreFromTaskbar` (WindowingHost) → a generic
   `animateWindowToRect(key, rect, onComplete)` / reverse; the WM (`js/runtime`) owns
   "minimize" and supplies the target rect (the chrome/taskbar gives it the rect).
   `beginMarquee` (InputHost) → deleted; the desktop (`js/chrome`) composes `beginDrag`
   + `rectsIntersect` (`js/shared`). Audit every contract method for a concept word.
6. **Collapse** — consolidate so each contract interface has ONE impl file (the
   `renderer/` + `projection/` + `input/` + `windowing/` folders collapse into
   `renderer.ts` / `projection.ts` / `input.ts` / `windowing.ts`, helpers private);
   the WM owns every z-band (`popupZ`, no hardcoded z).

## Done

`ls js/platform/dom` ≈ `ls js/platform/contract` (1:1, one impl export per interface);
no menu/dialog/sheet/toast files anywhere in `dom/`; `bunx tsc` 0; `menu-e2e` 23/23;
`dialog-e2e` baseline; `escape-e2e` ALL BLOCKED; desktop/windows/dialogs/menus
behave identically to v1.
