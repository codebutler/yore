// Toolbar widget — the top action bar for app windows (spec §UI custom-elements
// cb-toolbar; Phase-2 plan Task 6). Absorbs v1's <cb-toolbar> + the toolbar block
// of css/base.css: the element is now a plain emotion-styled <div> carrying a
// [data-toolbar] hook — NO `cb-toolbar` tag and NO `.cb-*` / `.pcui-*` class (v2
// CSS model: emotion paints, data-* is the query/selection surface).
//
// Composes toolbarRecipe (recipes/toolbar.ts): `variant` picks the chrome
// (default strip / floating palette / borderless card) and `density` drives the
// recipe's size axis ("compact" trims height/padding/gap). A plain Button child
// (variant "toolbar") or a ToolButton inherits the shared toolbar button look —
// the strip itself carries no per-button rules (v1 used a `.pcui-toolbar > button`
// descendant selector; in the emotion-only model each button styles itself).
//
// MenuButton (a toolbar button that owns a popup menu) is DEFERRED — it needs the
// Menu widget + popup-registry, which land in a later Phase-2 task.
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { toolbarRecipe } from "../recipes/toolbar.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type ToolbarVariant = "default" | "floating" | "card";
export type ToolbarDensity = "default" | "compact";

export interface ToolbarProps {
  variant?: ToolbarVariant;
  // "compact" trims height/padding/gap (the recipe's size axis).
  density?: ToolbarDensity;
  style?: StyleObject;
  children?: WidgetTree;
}

export function Toolbar(props: ToolbarProps = {}): ElementSpec {
  const style: StyleObject = {
    ...toolbarRecipe({ variant: props.variant ?? "default", size: props.density ?? "default" }),
    ...(props.style ?? {}),
  };
  // JSX <Box> routes through jsx(Box, props) → Box(props) → the SAME inert spec
  // a direct Box({…}) call produced (role/style/children projected identically).
  const spec = (<Box role="toolbar" style={style}>{props.children}</Box>) as ElementSpec;
  // [data-toolbar] is the query hook (window chrome / tests find the strip);
  // Box's spec builder only carries the BOX_ATTRS allowlist, so stamp it here.
  spec.attrs = { ...(spec.attrs ?? {}), "data-toolbar": "" };
  return spec;
}
