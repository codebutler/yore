# pc-ui style conventions (Phase 0)

This is the contract every pc-ui widget MUST follow from Phase 1 onward, and the contract every app MUST follow once the post-Phase-5 cleanup lands. The pc-ui refactor's goal is to absorb the `cb-*` web components into pc-ui widgets, drop all CSS files except `tokens.css` + `cursors.css` + a minimal reset, and stop apps from ever writing a class name.

## The only styling channel: `style: {} | () => ({})`

```js
Box({ padding: 8, color: "red" }); // shorthand: bag IS the style
Box({ style: { padding: 8, color: "red" } }); // explicit
Box({ style: () => ({ padding: state.padding }) }); // reactive — Solid effect-wrapped
```

The renderer's emotion instance turns the style object into a real class hash and stamps it on the element. Both shapes work today and will keep working — the renderer's `splitProps` in `primitives.js` collapses the shorthand into the explicit shape.

Function-valued style is REACTIVE — Solid `effect()`s the call so signal reads inside re-trigger style writes. The widget layer also accepts function-valued props for specific keys (`variant`, `active`, etc.) and rebuilds the style closure under the hood.

### Nested selectors work inside the style object

emotion's per-window instance handles the same nesting you'd write in a `.css` file (verified by `js/lib/pc-ui-dom/emotion-css.test.js`):

```js
Box({
  padding: 8,
  background: "var(--bg-button)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&:focus-visible": { outline: "2px solid rgb(var(--c-accent))" },
  '&[data-state="active"]': { background: "rgb(var(--c-accent) / 0.2)" },
  "& .child": { color: "purple" }, // descendant
  "& > .direct": { color: "teal" }, // direct child
  "@media (max-width: 600px)": { padding: 4 }, // media query
});
```

For keyframes, use the instance's `keyframes()` helper (Phase 1 will expose it from `emotion-css.js` alongside `css()`), or write `@keyframes name-here { from {…} to {…} }` inline inside a style object (the test pins both shapes).

## `className` / `class` are deprecated

The pc-ui-dom renderer's `writeStyleProp` still HONOURS `style: { className: "..." }` and `style: { class: "..." }` — it concats the value onto the element's class list so legacy app code keeps rendering during the refactor. But every match logs a one-time deprecation warning per unique value:

```
[pc-ui] className/class is deprecated; use style: {} for inline styles.
See <repo>/js/lib/pc-ui/STYLE-CONVENTIONS.md (seen on: "filer-row")
```

**Phase 5 will remove both props.** App code that targets a custom-element attribute (`<cb-tabs class="subtle">`) is unaffected — that path goes through `h("cb-tabs", { class: "..." })` and writes to the `class` HTML attribute, which the renderer's `setProperty` handles separately. The deprecation only fires inside the **style object**.

## Variant props convention

Widgets MAY accept named variants — short, English-meaningful prop values that map to internal style branches. Use this when:

- a widget has 2–5 well-known shapes that recur across apps (toolbar buttons vs. dialog buttons vs. inline link-styled buttons), AND
- consumers should NOT need to know the actual style differences

Prefer `primary`/`ghost` over `v1`/`v2`. Prefer `density: "compact"` over `dense: true`. Prefer `size: "sm" | "md" | "lg"` over numeric ratios — the design decision lives in the widget, not the call site.

For **one-off** combinations that don't repeat across the codebase, use `styled(Base, baseStyle)` instead — no need to litter the widget API with single-use variants.

Variant resolution lives in the per-widget recipe (`js/lib/pc-ui-recipes/<widget>.js`); `defineStyleConfig` already deep-merges `baseStyle` + `variants[name]` + `sizes[name]` + `compoundVariants`. The widget calls the recipe and spreads the result into its `style` bag.

### Variant proposals (Phase 1 spec — implement when porting)

The list below is the spec for Phase 1 widget agents. Each entry: which widget, the variant axes I propose, why each value exists, and which existing app usage drives the design.

#### Universal widgets

- **`Box({...})`** — primitive. NO variants; the only props are `style:` (and the attribute-shaped passthroughs `ref` / `hidden` / `aria-*` / `data-*` / `id` / `title` / etc., lifted off the bag in `primitives.js`). Repeat shapes go through `styled(Box, {...})`.
- **`Text({...}, value)`** — primitive. NO variants; same rules as Box. Higher-level text styling lives on `Label`.
- **`Image({...}, src)`** — primitive. NO variants. URL-driven; the icon-registry mapping lives on `Icon`, NOT here.
- **`VStack`/`HStack`/`Grid`** — layout. NO variants (the layout direction IS the discriminator). Existing layout props (`padding` / `gap` / `alignItems` / `justifyContent` / `width` / `height` / `flex` / `cols` / `rows`) are NOT variants — they're style passthroughs already covered by the `style: {}` channel. Keep them as ergonomic top-level props.

- **`Button({...})`** — `variant: "default" | "primary" | "subtle" | "ghost" | "link" | "toolbar" | "mini"`, optional `size: "sm" | "md" | "lg"`.
  - `default` — the current bordered-button look (current `baseStyle` from `buttonRecipe`).
  - `primary` — accent-tinted emphasis (already exists in `buttonRecipe`).
  - `subtle` — low-contrast / quieter than primary (already exists).
  - `ghost` — borderless transparent until hover; for toolbar-side floats. Today's apps build this from scratch with `border: none; background: transparent; &:hover {...}`.
  - `link` — text-only, accent-colored, underline-on-hover. Today: `Label({className: "link", onClick: ...})`.
  - `toolbar` — compact, square, icon-only; replaces today's `<cb-tool-button>`. (Or a separate `ToolButton` widget — see below.)
  - `mini` — small text-only buttons used for inline actions ("Show details" toggles in Mail/Cal/Wire).
  - `size` — applies after the variant. `md` is the default; `sm` for dense lists; `lg` for primary-action affirmations.
- **`Label({...})`** — `variant: "default" | "muted" | "caption" | "heading" | "code" | "link" | "value"`, optional `size: "sm" | "md" | "lg"`.
  - `default` — body text.
  - `muted` — dimmed for secondary info (`rgb(var(--c-fg) / 0.6)`-ish).
  - `caption` — small uppercase form-section labels.
  - `heading` — bigger / bolder; for in-pane section heads (NOT for window titles — `win.setTitle` owns those).
  - `code` — monospace, slightly tinted background; replaces ad-hoc `font-family: Geist Mono` snippets in Internals.
  - `link` — accent-colored clickable text; pairs with `onClick`.
  - `value` — tabular-numbers monospace for stats/counters (mines clock, calc display).
- **`Icon({ name, ...})`** — already accepts `size: number` and `color: string`. NO additional variants; the name IS the discriminator and the size knob is enough. Keep `className` support during Phase 0 (warning-only) so imperative consumers can migrate to `style:` later.

#### Form widgets

- **`Checkbox({...})`** — `variant: "default" | "switch"`, optional `size: "sm" | "md"`.
  - `switch` — the toggle-switch shape used in Settings; same boolean semantics, different paint.
- **`Radio({...})`** — `variant: "default"` (just `default` today; segmented-button radio groups would be a Phase 3+ Tabs/Segmented split).
- **`TextField({...})`** — `variant: "default" | "search" | "inline"`, optional `size: "sm" | "md"`.
  - `search` — rounded with a magnifier glyph slot (filer Find, mail subject filter, glyphs search).
  - `inline` — borderless / underline-only for rename-in-place (Filer label edit, Cal event titles in-grid).
- **`TextArea({...})`** — `variant: "default"`, optional `size: "sm" | "md" | "lg"`. Stays variant-light; resize/wrap behavior is style.
- **`Select({...})`** — `variant: "default" | "inline"` (the `<cb-select>` chip used inline in toolbars vs. a full row in a form), optional `size: "sm" | "md"`.
- **`Slider({...})`** — `variant: "default" | "compact"` (compact = thinner track, used inline in Amp's seek-bar shadow). NO horizontal/vertical variant — that's orientation, not styling; pass `orient: "horizontal" | "vertical"` directly.

#### Media widgets

- **`Video` / `Audio`** — no variants. They're escape-hatch host elements; styling is handled by the app's parent container.
- **`Progress({...})`** — `variant: "default" | "thin" | "indeterminate-pulse"`.
- **`Color({...})`** — no variants.
- **`Img({...})`** — primitive media; no variants.
- **`Webview({...})`** — no variants. URL/HTML in, iframe out.

#### OS-chrome wrappers (to be ABSORBED in Phase 1+)

These currently wrap `cb-*` custom elements. After Phase 1 they're built directly from `Box` + emotion styles, and their public prop surface is the only stable contract:

- **`Tabs({...})`** — `variant: "default" | "subtle" | "segmented" | "pills"`, optional `size: "sm" | "md"`.
  - `default` — today's underline-tab look.
  - `subtle` — quieter, for nested sub-tab strips (current `variant="subtle"` on `<cb-tabs>`).
  - `segmented` — boxed connected tabs (calendar view switcher today: month / week / day).
  - `pills` — rounded individual tabs (glyphs filter strip).
- **`Sidebar({...})`** — `variant: "default" | "compact"`, optional `density: "default" | "tight"`. Compact hides headers (filer narrow mode); tight reduces vertical padding for power-user list density (mail folder list at high item counts).
- **`Toolbar({...})`** — `variant: "default" | "floating" | "card"`, optional `density: "default" | "compact"`.
  - `floating` — overlay above content (paint tool palette).
  - `card` — borderless inside a parent panel (page editor inline toolbar).
- **`ToolButton({...})`** — wraps a single toolbar button. Variants align with `Button({variant: "toolbar"})` — this widget MIGHT collapse into `Button` itself once we know the call shape works.
- **`MenuButton({...})`** — `variant: "default" | "compact"`. Compact = no caret affordance for menus shown on click only.
- **`Statusbar({ density: "default" | "compact", selectable?: boolean })`**. Today's `<cb-statusbar>` already has `.cb-selectable` and the height/padding/font rules in `css/cb-window.css`; the absorbed widget bakes them into a `Statusbar` recipe.
- **`Empty({...})`** — `variant: "default" | "overlay"` (overlay is today's `data-overlay`), optional `size: "sm" | "md" | "lg"`.
- **`ShareStatus({...})`** — `variant: "default"`. The status chip itself is single-shape today; future themes (mini, badge-only) would be added as variants.
- **`Tree({...})`** — `variant: "default" | "compact"`. No `dense` flag — variant value carries the semantic.
- **`Table({...})`** — `variant: "default" | "compact"`, optional `density: "default" | "comfortable" | "compact"`. The `<cb-table>` engine stays; the widget's job is styling/zebra/sticky-thead options that today live in per-app CSS.

#### Internal-only

- **`Canvas`** — no variants. Raw escape hatch.

### Out of scope for variant API (handled elsewhere)

- **Per-app theme overrides.** Belong in `css/tokens.css` token values (light/dark already handled).
- **Window-level chrome** (titlebar font, close-button color). That's `cb-window`'s job; pc-ui doesn't touch chrome.
- **Cursors.** Bound to CSS variables in `css/cursors.css`; widgets reference them via `cursor: var(--cursor-pointer)`. NOT a variant.

## Repeating shapes: use `styled(BaseWidget, {...})`

When a one-off composition recurs in two-or-three places but doesn't warrant a variant on the widget itself, use `styled()`:

```js
import { Box, styled } from "pc-ui";

const Tile = styled(Box, {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: 8,
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
});

// Call site reads exactly like the underlying widget — the bake-in is
// transparent. Per-call style overrides win:
Tile({ width: "100%", style: { padding: 4 } }, Icon({ name: "close" }));
```

Reactive caller-style still tracks. Chained `styled(styled(Box, A), B)` merges in order — outer (B) wins per key. See `js/lib/pc-ui/styled.js` + `styled.test.js` for the merge contract.

If the same `styled()` shape appears in 4+ files, it's time to promote it to a named widget or variant.

## Why the rules

- One channel (`style: {}`) means one set of warnings, one set of tests, one mental model.
- Variant names express the design intent at the call site (`variant: "primary"` reads better than a per-app class).
- emotion handles nested selectors and media queries, so widgets don't need imperative class toggles for state.
- `className` going away kills a whole category of "where did this rule come from?" debugging — the only place styling can live is the style object itself.
