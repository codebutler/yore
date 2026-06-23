# Burst — roadmap / task list

Living checklist for Burst. Phases 0–6 are merged into the feature branch
(`claude/compassionate-ride-237o3h`, PR #283). Everything below the line is
the remaining backlog, in rough value order. See `SPEC.md` §10 for the
original phase plan.

## Done

- [x] **Phase 0 — skeleton**: manifest + registry, pure `model.js`/`serialize.js`, document window (saves/undo/revert/rename-follow), SVG layout
- [x] **Phase 1 — shapes & select**: rect/ellipse/line, pixel-snap, move/8-way resize, delete, z-order, Properties + Layers panels
- [x] **Phase 2 — pen, text, bitmap**: polyline pen, inline text editor, image placement (embed as `data:` URL)
- [x] **Phase 3 — fills, stroke, effects, styles**: solid/linear/radial fills, stroke cap/join/dash, live-effect stack (shadow/glow/blur/adjust), reusable Styles
- [x] **Phase 4 — export & align**: PNG (2×) + SVG export, align single object to canvas
- [x] **Phase 5 — multi-selection**: marquee, shift-click, Cmd+A, multi-move/delete/z-order, align + distribute
- [x] **Phase 6 — group / ungroup**: Cmd+G / Cmd+Shift+G, group moves/resizes as one, group-level opacity + effects

## Backlog

### High value

- [x] **Bézier pen handles** — click-drag each anchor to pull out symmetric handles; paths render as cubic curves.
- [x] **Anchor subselect editing** — subselect tool (A) drags path anchors (handles follow) and control handles (mirrored, Alt to break).
- [x] **Slices & web export** — Slice tool draws named export regions (dashed guides); per-slice 2× PNG export from the Slices panel.

### Medium value

- [x] **Symbols** — create from selection, place instances from the Symbols panel, double-click to edit the master in an isolated mode (scratch doc + scratch undo); edits propagate live to every instance.
- [x] **Boolean path ops** — union/subtract/intersect/exclude via vendored polygon-clipping; shapes flattened to polygons, result stored as an even-odd multi-ring path (holes render correctly). Combine section in the multi-select panel.
- [x] **Real-time collaboration** — host/peer over y-session (Yjs+Trystero); whole-document sync via a Y.Map; host-authoritative, peers get a live read-only view; `burst:join` invites + share-status chip. (Multi-peer sync verified on the PR preview.)

### Quick wins / polish

- [x] **Arrow-key nudge** — move selection 1px (Shift = 10px) with arrow keys (coalesced into one undo step per gesture).
- [x] **Layer show/hide/lock toggles** — custom Layers panel with per-layer eye + lock toggles, active-layer highlight, nested object rows.
- [x] **Canvas background & size controls** — Document section in the panel (shown when nothing is selected) sets width / height / background.
- [x] **Rotation handle** — rotate via a knob on the selection box (15° steps with snap/Shift) or the Properties "Rotation" field; render applies an SVG `rotate()` transform.
- [x] **Multiple layers** — add/delete layers (+ / trash in the Layers header); new objects land on the active layer; hidden layers drop from the canvas + exports.
- [x] **Stroke inside/outside alignment** — center/inside/outside via the Stroke "Align" select; rendered with a split fill + clipped (inside) / masked (outside) double-width stroke.

## Notes

- Keep the bun-test/Playwright split: pure geometry in `model.js`/`serialize.js` (unit-tested), DOM/interaction in `render.js`/`panels.js`/`index.js`/`export.js` (Playwright-verified).
- Every increment: run all four CI gates, drive headless to reproduce, commit a `.screenshots/<branch>/` shot + sidecar, update the PR.
