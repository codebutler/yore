# Grid contract and conformance inventory

**Issue:** #2714

This inventory describes the current semantic contract, not the entire CSS Grid
specification. Source: `LayoutState` in `sdk/platform/renderer/types.ts:377`,
fluent authoring in `sdk/gui/internal/widgets/widget.ts:655`, and DOM lowering in
`sdk/platform/renderer/dom-renderer.ts:1438`. All rows below remain in scope for
the completed backend. Passing the calculator subset does not establish the
remaining rows.

| Semantic property/API | Concrete production caller | Current engine/adapter path | Evidence and remaining work |
| --- | --- | --- | --- |
| `columns`, `Grid(n)`, `gridCols`, `cols` | Calc `apps/calc/view.ts`; Clock `apps/clock/view.ts:283` | `setGridTemplateColumns`, `Minmax(Points(0), Fr(1))` | Engine probe, `yoga-layout.test.ts`, and real `skia-grid.test.ts` verify equal columns, intrinsic content, resize and reorder. Fixed-minimum bug corrected in readable source patch. |
| `columnSpan`, `colSpan` | Calc zero key `apps/calc/view.ts:60`; Internals `apps/internals/view-network.ts:360` | `setGridColumnEndSpan`, reset with `setGridColumnEndAuto` | Probe and real renderer verify row-crossing spans and reorder. Adapter verifies clearing a span. |
| `columnTracks`, `gridTracks` | Calendar agenda `apps/calendar/views/agenda.ts:96`, invitation `apps/calendar/invite-card.ts:60` | `setGridTemplateColumns`, including native Points/Percent/Fr/Auto and linear calculated tracks | Adapter and real renderer verify px/%/fr resizing. Native calculated tracks preserve percentage coefficient plus point offset, including intrinsic-container second-pass resolution, negative used-size clamping, resize/reset, nested percentages, padding/border, min/max constraints and spanning regressions. Existing upstream tests exercise Auto; toolkit-level Auto conformance still needed. |
| Reactive `bindGridTracks` | Omnia `apps/omnia/view.ts:314` | Same retained `columnTracks` updates | Adapter and real mounted reactive binding fixture verify track replacement and retained scene identity. |
| `rowTracks`, `gridRows` | Omnia `apps/omnia/view.ts:301` | `setGridTemplateRows`, including native linear calculated tracks | Adapter and real renderer verify explicit row sizes and clearing; native probes cover calculated definite rows and reset. Auto row-track fixture still needed. |
| Numeric/fractional `autoRowTrack`, `gridAutoRows` | Calendar month `apps/calendar/views/month.ts:60` | `setGridAutoRows` | Numeric implicit rows verified by adapter and real renderer; fractional implicit rows still need toolkit-level conformance. |
| Intrinsic row height (unspecified tracks) | Calc, nested-grid fixture | Native intrinsic track sizing plus measured leaves | Real renderer verifies unequal heights and text/font size changes. |
| `autoColumnsMin`, `gridAutoColumns` | Machines gallery `apps/machines/gallery-view.ts:117`; Internals `apps/internals/view-network.ts:152` | Native `setGridAutoFillColumns(N, true)` | Native repeat count/track semantics implemented. Finite-positive admission occurs before shared mutation; direct adapters reject inherited malformed values before batch mutation. Real renderer verifies narrow/wide, gutters, empty retained tracks and resize against DOM geometry. |
| `autoFillColumnWidth`, `gridAutoFill` | `sdk/gui/internal/widgets/icon-grid.ts:104`; Glyphs `apps/glyphs/view.ts:199` | Native `setGridAutoFillColumns(N, false)` | Native fixed-track auto-fill implemented. Finite-positive admission occurs before shared mutation; explicit `undefined` clears and omission retains accepted state. Real renderer verifies unused tracks, narrow overflow, resize and reset against DOM geometry. |
| `columnSubgrid`, `subgridColumns` | Internals event row `apps/internals/view-network.ts:359` | DOM `subgrid`; adapter currently rejects | Requires inherited parent track sizing and gaps, spanning parentage, child contributions and relayout. Do not substitute unrelated nested equal tracks. |
| `max-content` track length | Properties `shell/file-manager/properties-window.ts:216`, `:244`, `:266` | Native `GridTrackType.MaxContent`, generated from the upstream enum source | Implemented non-spanning/spanning max-content sizing. Real text fixture verifies content changes, resize, overflow and template reset against DOM geometry. |
| `min-content` tracks & auto-row keywords | Internals `apps/internals/view-network.ts:305` (`min-content`) | Native `GridTrackType.MinContent` for `rowTracks`/`autoRowTrack`; adapter min-content inline contribution resolution for `columnTracks` | Explicit `min-content` `rowTracks`, `autoRowTrack`, and `columnTracks` (including spanning items, margins, resize, content updates, and template reset) are verified in `yoga-layout.test.ts` and real `skia-grid.test.ts`. |
| Gaps, padding, border-box sizing | Calc; Calendar; Machines gallery | Native row/column gaps, padding and border values | Calculator and real nested grid cover gaps/padding, adapter covers border reset. Independent asymmetric gap/border grid fixture still needed. |
| `align`, `alignSelf`, `justify`, `contentAlign` | Calendar and Machines gallery (`alignContent("start")`) | `setAlignItems`, `setAlignSelf`, `setJustifyContent`, `setAlignContent` | Real renderer verifies center/end/between track alignment, centered items, end self override and reset. Engine probe verifies end/flex-end aliases including overflow. Baseline and remaining distribution variants still need fixtures. |
| Hidden/detached/reordered grid children | Public retained widget operations | Display.None, native removal/reinsertion | Real renderer verifies reorder, hide/reveal and detach/reinsert placement with retained identity. |

Public `Length` also allows calculated, viewport, font-relative and environment
lengths. The adapter linearizes calculated tracks into a native percentage
coefficient plus absolute point offset, resolving non-percentage units through
explicit layout metrics; standalone `fill` is the equivalent native 100% track.
Existing length unit tests do not prove every track sizing interaction. Its
`content`, `none`, and `max-content` variants are not all valid/equivalent CSS track syntax.
Before widening support, define valid track inputs explicitly and test both
lowerings; do not accept an arbitrary `Length` only to fail inside painting.

The toolkit currently has no general named grid lines/areas, explicit row-start
or column-start, row-span, auto-flow/dense, row subgrid, or justify-items/self
fields. Yoga bindings exposing such setters do not by themselves add toolkit
requirements or establish support. Table cell spans are a separate table-domain
contract, not `LayoutState.columnSpan`.

## Reproduce the current evidence

- `bun scripts/renderer/check-yoga-grid.mjs vendor/yoga/yoga.mjs`
- `bun test sdk/platform/renderer/yoga-layout.test.ts sdk/platform/renderer/skia-grid.test.ts`
- `bun scripts/renderer/check-yoga-upstream.mjs <current-source> <proposal-source>`
- Grid auto-fill admission: `/private/tmp/renderer-step6-grid-autofill-admission-20260908/COMMANDS.md`
  with parent acceptance in `/private/tmp/renderer-step6-parent-autofill-20260908.log`.
- Calculated Grid-track acceptance: native base 849 plus four maintained
  regressions (853 total), with final full-suite/gate evidence in
  `/private/tmp/renderer-step6-parent-viewport-grid-final-20260908/EVIDENCE.md`.

The exact source revisions and rebuild recipe are in `vendor/yoga/SOURCE.md`.
The 718 upstream cases complement the toolkit fixtures; they do not prove that
our adapter exposes every behavior correctly. Add fixtures through the real
renderer as each remaining contract becomes supported. No unsupported row may
be removed from the completion checklist merely because Calc does not use it.
