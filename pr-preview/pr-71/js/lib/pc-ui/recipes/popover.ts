// Popover panel recipe — the floating-panel surface chrome (widget-pixel-parity).
// Matches v1's body-mounted popover panel from js/apps/buzz/popover-styles.css
// (`.cb-buzz-smiley-popover` / `.cb-buzz-mention-popover` / `.cb-buzz-context-menu`):
// a bg-window fill, a 1px accent/0.55 border, and the signature 2px 2px 0
// accent/0.2 hard offset shadow. v1 has NO arrow tail — the plain variant is the
// faithful default; the arrowed variants are an opt-in v2 extension that adds the
// CSS-triangle pseudo on the panel's edge (placement axis = which edge).
//
// Shape: a single `variant` axis keyed by the arrow state + placement. The base
// carries the shared panel chrome; each variant either no-ops (`plain`) or adds
// the arrow pseudo-element pointing toward the anchor. State branches (none here
// — the panel itself has no hover) would live as nested emotion selectors inside
// a variant block. Token-only colors throughout; resolves to a merged emotion
// StyleObject the widget feeds straight to the renderer.
import { defineRecipe } from "../recipe.ts";

// The arrow triangle's leg, in px — sized so the 8px tail reads at the same
// weight as v1's 1px border without overpowering the hard shadow.
const ARROW = 6;

// Shared border tint, reused by the arrow pseudo so the tail color tracks the
// panel border exactly.
const BORDER = "rgb(var(--c-accent) / 0.55)";

export const popoverRecipe = defineRecipe({
  // The v1 panel chrome shared by every variant: the bg-window fill, the 1px
  // accent border, the 2px 2px 0 accent/0.2 hard offset shadow, and the 200px
  // min-width every v1 panel carries (.cb-buzz-mention-popover / -context-menu
  // both set min-width, the smiley grid is min-width via its 4×28px columns) —
  // so a short body still fills out to the panel's natural width instead of
  // shrinking to the text. border-box, because v1's panels inherit the global
  // `* { box-sizing: border-box }` from base.css — so the 200px is the OUTER
  // width (border + padding + content), NOT the content width. A content-box
  // 200px would render 222px wide (200 + 20 padding + 2 border) and overflow,
  // which was the parity miss. No padding here — padding is the content's
  // concern (the smiley grid used 4px, the mention list 2px), so the widget
  // applies it per call (inside the 200px box, border-box).
  baseStyle: {
    position: "relative",
    boxSizing: "border-box",
    minWidth: "200px",
    background: "var(--bg-window)",
    border: `1px solid ${BORDER}`,
    boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    color: "rgb(var(--c-fg) / 0.85)",
  },
  variants: {
    // v1-faithful: a plain bordered panel, no tail.
    plain: {},
    // Arrow tail centered on the BOTTOM edge — the panel sits ABOVE its anchor
    // (v1's default placement) and points down toward it.
    above: {
      "&::after": {
        content: '""',
        position: "absolute",
        top: "100%",
        left: "50%",
        marginLeft: `${-ARROW}px`,
        borderLeft: `${ARROW}px solid transparent`,
        borderRight: `${ARROW}px solid transparent`,
        borderTop: `${ARROW}px solid ${BORDER}`,
      },
    },
    // Arrow tail centered on the TOP edge — the panel sits BELOW its anchor and
    // points up toward it.
    below: {
      "&::after": {
        content: '""',
        position: "absolute",
        bottom: "100%",
        left: "50%",
        marginLeft: `${-ARROW}px`,
        borderLeft: `${ARROW}px solid transparent`,
        borderRight: `${ARROW}px solid transparent`,
        borderBottom: `${ARROW}px solid ${BORDER}`,
      },
    },
  },
  defaultProps: { variant: "plain" },
});
