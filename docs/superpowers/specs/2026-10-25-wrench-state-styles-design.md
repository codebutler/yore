# Wrench: designable styling and state styles

## Why

Calc (`apps/calc/calc.wap`) is a Wrench app whose `formLoad` spends ~25
lines styling controls in code: hover/pressed/selected looks, padding,
radius, fonts, accessible names, a column span, mobile ternaries. A form
designer whose sample app has to style itself in code is not doing its job.
Most of those lines exist because:

1. a toolkit default is wrong (a tinted button loses its hover), or
2. the designer has no row for a property the toolkit already has, or
3. the designer has no way to say how a control looks in a state.

The goal is that a Wrench author never writes style code for a static look
or a state look. Code keeps only program logic: initial state, bindings,
*when* a control is selected.

Retro-future angle: VB6 never had hover states; the web got them as CSS
pseudo-classes nobody designs visually. Here they are just another thing
you pick in the designer and see on the canvas.

## Goals

- Fix the defaults that force style code (slice A).
- Add designer rows for the per-control properties Calc needs (slice B).
- Let the designer author per-control state looks — Hover, Pressed,
  Selected, Focused — previewed on the canvas (slice C).
- Rewrite `calc.wap` so `formLoad` is init + bindings only (slice D).

## Non-goals

- Named reusable styles ("Operator key" applied to four buttons).
  Multi-select editing covers Calc; revisit only if that proves painful.
- A Disabled state look. `disabled` is recipe-only today
  (`WidgetRecipeDefaults.disabled`); adding an authored key means new
  resolver-order rules in both renderers. Later, if wanted.
- State looks that differ per layout (no "mobile hover").
- Designer data bindings for `bindText`/`bindSelected`.

## Anti-goals

- Any Calc- or app-specific branch in the toolkit, designer or runtime.
- A renderer-specific implementation: everything resolves through
  `resolveWidgetStyle` (`sdk/platform/renderer/widget-defaults.ts`), which
  both DOM and Skia already use.
- A theme colour frozen to hex anywhere in the pipeline.
- A compatibility path for old `.wap` files (Wrench keeps none).

## Slice A — defaults that force style code

**A1. Hover/pressed wash composites over the background.** Today a
user-set `background()` is authored static paint, which outranks recipe
hover/pressed (`widget-defaults.ts:1078`), so a button tinted `accent@0.07`
hovers at `accent@0.1` — barely visible — and Calc hand-codes hover and
pressed per key. Fix: add an overlay field to `PaintRefinementState`
(painted after `background`, and after `linearGradient` if both are set —
`linearGradient` over `background` in `DATA_TABLE_HEADER_DEFAULTS` is the
precedent; Skia `skia-painter.ts:1024`, DOM `style-declarations.ts:269`) and
move the hover/pressed washes of `BUTTON_DEFAULTS`, `TOOL_BUTTON_DEFAULTS`
and the tint face onto it. The authored hovers in `button.ts`'s `icon`,
`iconLabel` and tool-icon faces (`button.ts:244-292`) move to the overlay
too, or they still clobber a user background. The `dialog()` face stays as
it is: its hover replaces an opaque face-set background, so an overlay
would change every dialog's hover. *(Planning; my call.)* With the
same alphas, an untinted button looks exactly as today; a tinted one gets
tint + wash (Calc: 0.07 + 0.1 ≈ 0.16, 0.18 + 0.1 ≈ 0.28 — the values it
hand-codes).

The wash belongs to the recipe's own hover/pressed only. An authored state
look that sets a background for that state (`.hover(Style().background(…))`,
a designer state section) is the *final* colour: it replaces the wash
rather than stacking under it, as authored states outrank recipe states
today. So the ~84 existing `.hover(…)` callers keep their pixels; only
buttons with a static `background()` and no authored hover change (they
gain the wash). Calc's pressed keys move from its hand-coded tint + 0.1 to
tint + the standard pressed wash (0.18): an intended difference. *(Builder
check; my call.)*

**A2. Button's selected/pressed-in look.** A Button marked `selected` or
`pressed` gets a standard latched look by default (an accent wash on the
overlay, as above), so a toggle needs no `selectedStyle`. Exact alpha is
the builder's call; it must read as "held in" over a tinted background.

**A3. Smaller defaults.**
- A Button's text is its accessible name unless one is set (drop
  `ariaLabel(button.text)`). Check whether this already holds; if so, the
  Calc line is simply redundant.
- A Fill-sized axis implies a zero minimum (`sizing.ts` already "owns"
  min/max). Verify Calc's `minW(0)` is redundant; if not, fix sizing.
- A Form's default background is the window colour. Check what Form paints
  today and whether Calc's two `background(Color.window)` lines do anything.
- `noOutline()` is dropped from Calc, not designed: keys keep their focus
  ring.

## Slice B — designer rows for existing toolkit properties

Add `@wren-design` rows (in the TypeScript, regenerated — never hand-edited)
for: corner radius (Box, Button, Text), padding as two rows, Horizontal
Padding and Vertical Padding (Figma's shape), on Button and Text, since
Calc needs `padX` ≠ `padY` *(builder check; my call)* — Box keeps its
single all-sides Padding row, which every flow consumer carries *(planning;
my call)*, line height (Text; Button's recipe line height is in px), no-wrap (Text), accessible name (every
control; the `ariaLabel` setter), grid column span (a "layout in parent"
row, shown when the parent's flow is `grid`, beside Width/Height sizing),
and grid row tracks on a grid Box (`gridRows`, fractions). Each row must be
mobile-overridable through the existing mechanism (`canOverrideOnMobile`)
so Calc's `mobile ? a : b` ternaries become `mobile:` values.

Calc's `displayFont()`, `size()` and `weight("bold")` calls duplicate the
Font row and are deleted; bold goes in the Font value.

## Slice C — state styles in the designer

### What the author sees

- **State picker.** The Design tab gets a third labeled picker beside
  `Layout:` and `Preview:` — **State: Normal ▾** (Normal, Hover, Pressed,
  Selected, Focused). Like `Layout:` (`view.ts:3377`), it is a *preview*: the
  selected controls on the canvas paint as if in that state. It does not
  re-target Properties. (Eric chose this over a picker that switches
  Properties into a state mode, after mockups of both.)
- **State sections in Properties.** A control's state looks appear as
  collapsible labeled sections (`PropertySection` with a `label`) titled
  Hover / Pressed / Selected / Focused, after the normal rows. A section
  exists only once the control has that state look; the control's
  right-click menu (and the Properties row context menu) gets
  **State Looks ▸ Hover / Pressed / Selected / Focused** (checkable rows:
  checking adds the look, unchecking removes it), and a state row's context
  menu offers Remove. *(Planning; my call: no header button, because the
  grid disposes a section's tool widgets when it rebuilds.)* Each section lists only the
  state-capable rows: Background, Foreground, Border, Opacity, Weight,
  Underline, Shadow, Cursor — the `PaintRefinementState` fields that `Style`
  exposes. Defaults (`bindDefaults`) are the control's Normal values, so an
  inherited value shows dimmed and an override bold, exactly as the mobile
  rows do (`props.ts` `defaultsFor`). Clearing a row's value removes that
  field's override.
- Opening a section (or selecting a row in it) sets the State picker to
  that state, so the canvas shows what is being edited. (Builder may drop
  this if it fights the grid's selection model; the picker alone is
  acceptable.)
- **Multi-select works.** Selecting the four operator keys shows the
  sections all of them share, with `bindMixed` for differing values, and an
  edit applies to all of them as one undo step. (The mobile machinery is
  single-selection only — `mobileKeysFor`, `applyPropertyEdit` — and must
  not be copied as-is.)

### File format

`ControlSpec` gains a sparse `states` map of state → field → `PropValue`:

```yaml
props:
  background: accent@0.07
states:
  selected:
    background: accent@0.28
```

Keys are `hover`, `pressed`, `selected`, `focus`; fields are the
state-capable row keys above. Colours go through `colorYaml` /
`colorFromYaml` (token, hex, or `{light, dark}`), never frozen. A
`parseStates` in `sdk/wren/runtime/form-model.ts` validates keys and
field types and rejects unknown ones; serialization writes every look the
control has — an empty one as `{}`, since a look exists once added, before
any field is set — in state order, fields sorted. `PROJECT_VERSION` (`sdk/wren/runtime/project-model.ts:95`) goes 12 → 13; older files are
refused as today. Every shipped sample and `.wap` is re-saved at 13.

Collab (`apps/wrench/collab-model.ts` `flatten`): flatten each field to its
own leaf (`states:hover:background`) so two people editing different
fields of one state merge. Builder may choose one blob per state if the
leaf form needs a second nesting level `flatten` cannot express; say which
in the PR.

### Run time and designer

- At build (`sdk/wren/runtime/controls/widget-control.ts` `control()`), each
  state's fields become the widget's state style: `hover` → `.hover`,
  `pressed` → `.active`, `selected` → `.selectedStyle`, `focus` →
  `.focusStyle`.
- The designer replays edits live, including removals, so the toolkit
  needs (a) a way to *replace* a state's refinement or clear one field —
  `#stateStyle` (`widget.ts:3190`) only merges today — and (b) a reader so
  the `unchanged` skip still works. The mechanism (a per-state replace
  method, a control-level hook outside the row setters) is the builder's
  call; it must be available to Wren as public API only if a program has a
  use for it, else stay internal.
- **Forced state preview.** No forced-state path exists; DesignSurface's
  capture layer means designer widgets never see real hover. Add a
  `previewState` paint flag (shaped like `colorScheme`, `widget.ts:1738`)
  consumed in `widgetPaintContext` → `resolveWidgetStyle`, the single place
  both renderers resolve state. `InteractionState.fileDropActive` is the
  precedent. It only affects paint, never semantics or input. Forcing
  Hover on a tinted button must show tint + wash (A1).
- Debug: `localStorage["yore.wrench.stateDebug"]="1"` → `[wrench-state]`
  lines for picker changes, section edits, and what each control was built
  with.

## Slice D — Calc

Rewrite `apps/calc/calc.wap` in the designer's terms: static looks as
props/mobile values, the operator keys' Selected look as a state section
(their hover/pressed come free from A1), `keyZero` column span 2, mobile
grid rows. `formLoad` keeps `CalcState.init()`, `resultText.bindText(…)`,
and the operators' `bindSelected(…)`. Visual check against a `main`
worktree on both renderers (DOM and `?renderer=skia`), desktop and mobile,
idle and with an operator pending; the pixels should match except where
noted.

## Constraints

- Gates: `bun run lint && bun run format:check && bun run typecheck` plus
  targeted tests (no full local `bun test`); Wren bindings regenerated and
  committed (`bun run build:wren-bindings`).
- A1 changes every button's hover pixels on tinted buttons across the
  desktop. Before/after screenshots from a `main` worktree on at least
  Calc, one dialog, and one toolbar; check `skia-degradation.test.ts` and
  recipe tests for pinned shapes.
- Order: A, then B, then C, then D. A and B each ship value without C;
  each slice is its own PR. D lands with C.

## Left to the builder

Exact alphas for the latched look; how the overlay is named and stored;
the state replace/clear API shape; whether state sections auto-sync the
State picker; leaf vs blob collab flattening; which designer rows get
which `@wren-design` labels.
