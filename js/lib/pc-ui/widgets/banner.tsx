// Banner widget — the inline notice strip (spec §Widget catalog, Content group).
// Absorbs v1's ad-hoc `.text-banner` / `.write-banner` / `.sheet-banner`
// read-only strips and the `.server-banner` / `.server-banner-warn` callouts
// (js/apps/text/style.css:17, js/apps/server/style.css:46,55) into one
// Box-based pure data builder.
//
// A thin composition over the Box primitive: the variant matrix comes from
// bannerRecipe (recipes/banner.ts — declarative recipe, NOT a hand-rolled map).
// Three variants:
//   - readonly → accent-tinted full-width bar with a 1px accent bottom-border
//     (the "Read only — this file lives on another machine." notice that
//     Text/Page/Sheet show above the editor).
//   - info     → 3px accent left-border callout with a faint fill (server notice).
//   - warning  → the info layout with a red left-border + red fill (server warn).
//
// The message is the widget's child, so a reactive accessor child (e.g. text
// swapped to "Connecting to host…") survives verbatim — it passes straight
// through to the Box. [data-banner] + [data-variant] are stamped on the JSX as
// selector hooks. Token-only colors (rgb(var(--c-fg)/α), rgb(var(--c-accent)/α)).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/). Returns an inert
// ElementSpec (see primitives/spec.ts for the sandbox invariant).
import { Box } from "../primitives.ts";
import { bannerRecipe } from "../recipes/banner.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type BannerVariant = "readonly" | "info" | "warning";

export interface BannerProps {
  /** Look of the strip; defaults to `readonly` (the document-app read-only bar). */
  variant?: BannerVariant;
  /** Call-site style overrides, merged after the recipe. */
  style?: StyleObject;
  /**
   * The notice text (or richer content). A reactive accessor child survives
   * uncalled — it reaches the underlying Box verbatim.
   */
  children?: WidgetTree;
}

export function Banner(props: BannerProps = {}): ElementSpec {
  const variant: BannerVariant = props.variant ?? "readonly";
  const style: StyleObject = {
    ...bannerRecipe({ variant }),
    ...(props.style ?? {}),
  };
  // data-banner / data-variant set directly on the JSX — Box forwards data-*
  // through to the element's attrs, so no spec.attrs mutation is needed.
  return (
    <Box role="status" data-banner="" data-variant={variant} style={style}>
      {props.children}
    </Box>
  ) as ElementSpec;
}
