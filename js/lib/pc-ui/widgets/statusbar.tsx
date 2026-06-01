// Statusbar widget — the OS-standard footer for app windows (spec §UI
// custom-elements; CLAUDE.md §UI primitives — every app window's footer goes
// through this, never a bespoke `.app-statusbar` div). Phase 2 Task 6.
//
// Composes the statusbarRecipe (recipes/statusbar.ts) over a Box. Density picks
// the recipe's size axis; `selectable` opts inner text into user-select (for
// copyable status content). The element is a plain emotion-styled <div> carrying
// a [data-statusbar] hook — NOT a `cb-statusbar` tag or `.cb-*` class (v2 model:
// emotion paints, data-* is the query surface). Pure data builder, no DOM.
//
// Authored in JSX (spec line 187): `<Box style={...}>{children}</Box>` calls
// Box(props) → the SAME inert ElementSpec a direct `Box({...})` call produced, so
// the emitted spec is byte-identical (tag/style/children unchanged). children
// forward verbatim — a FUNCTION child survives as a function for the renderer's
// reactive slot wiring; we never call it here. The [data-statusbar] query hook
// (window chrome / tests find the footer) rides directly on the JSX — Box
// forwards data-* through to the element's attrs (the Banner/Splitter idiom), so
// no post-build spec.attrs mutation is needed.
import { Box } from "../primitives.ts";
import { statusbarRecipe } from "../recipes/statusbar.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export interface StatusbarProps {
  // "compact" trims height/padding/font (the recipe's size axis).
  density?: "default" | "compact";
  // Make inner text user-selectable (copyable counts/paths).
  selectable?: boolean;
  style?: StyleObject;
  children?: WidgetTree;
}

export function Statusbar(props: StatusbarProps = {}): ElementSpec {
  const style: StyleObject = {
    ...statusbarRecipe({ size: props.density ?? "default" }),
    ...(props.selectable ? { userSelect: "text" } : {}),
    ...props.style,
  };
  return (
    <Box data-statusbar="" style={style}>
      {props.children}
    </Box>
  ) as ElementSpec;
}
