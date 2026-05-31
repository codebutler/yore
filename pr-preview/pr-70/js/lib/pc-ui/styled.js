// styled(Base, baseStyle) — pc-ui composition helper for "this widget
// is BaseWidget with some baked-in styling".
//
// Usage:
//
//   import { Box, styled } from "pc-ui";
//   const Tile = styled(Box, {
//     display: "flex", alignItems: "center", padding: 8,
//     border: "1px solid rgb(var(--c-accent) / 0.4)",
//     "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
//   });
//   // Caller — variadic children, like the wrapped widget:
//   Tile({ width: "100%" }, Icon({ name: "close" }), Text(null, "Close"));
//
// `Tile` is a function with the SAME call shape as the underlying
// widget (`(props, ...children) => node`). The caller's `style: {...}`
// merges on top of the styled() baseStyle so per-call overrides win.
//
// Reactive merging: if the caller passes `style: () => ({...})`, the
// helper returns a function-style so emotion's effect-driven
// reconciliation keeps tracking the caller's signal. The base style is
// re-merged on every read so signal updates still see the baked-in
// rules. The same goes for any other prop the caller hands as a function
// — styled() doesn't touch those; they pass straight through to the
// underlying widget, which already knows how to wrap them in effects.
//
// Nested selectors (`&:hover`, `&[data-state="active"]`, `@media (...)`,
// `& .child`) inside baseStyle work — emotion's per-window instance
// emits them as real CSS rules keyed by the parent class. See
// `emotion-css.test.js` for the capability matrix.
//
// `styled()` is NOT a CSS abstraction — it's a CALL abstraction. The
// underlying widget still does the actual rendering; styled() just
// pre-fills its `style:` prop bag. So `styled(Button, {...})` works
// exactly because Button accepts `style:` and merges it onto its
// own recipe-derived bag (Button's own `variant`/`active` styling
// still applies — styled() decorations come on top via prop merge).
//
// If you find yourself reaching for `styled(Box, {...})` repeatedly
// with the same shape, it's a hint that the variant should live on
// Box itself or as a recipe — see STYLE-CONVENTIONS.md.

/**
 * @template {(props?: any, ...children: any[]) => any} W
 * @param {W} Base — any pc-ui widget that accepts `style: {} | () => {}`
 * @param {Record<string, any>} baseStyle — emotion-shaped style object;
 *   may contain &:hover / @media / & .child nested selectors.
 * @returns {(props?: any, ...children: any[]) => ReturnType<W>}
 */
export function styled(Base, baseStyle) {
  return function styledWidget(props, ...children) {
    const merged = mergeStyleProps(baseStyle, props);
    return Base(merged, ...children);
  };
}

// Compose the caller's prop bag (which already follows the widget's
// own contract — `style: {...}`, plus any sibling attribute-shaped
// passthroughs like `ref`, `onClick`, `hidden`, etc.) on top of the
// styled() baseStyle:
//
//   - Caller's `style: {...}`   → merge over baseStyle, caller wins
//     per-key. Spread is shallow — nested branches like `&:hover` get
//     wholesale-replaced if both sides set them (matches React/emotion
//     conventions; if you want partial-merge, use a recipe).
//
//   - Caller's `style: () => ({...})` → wrap in a thunk that re-reads
//     the signal and re-merges; the underlying widget will install one
//     effect on the thunk.
//
//   - Caller passes no `style:` at all → use baseStyle as-is.
//
// Sibling passthroughs (ref, onClick, hidden, aria-*, data-*, etc.)
// pass through to Base verbatim — styled() doesn't know which keys
// the underlying widget treats as passthroughs, and shouldn't need to.
function mergeStyleProps(baseStyle, props) {
  if (!props) return { style: baseStyle };
  const { style: callerStyle, ...rest } = props;
  if (callerStyle == null) {
    return { style: baseStyle, ...rest };
  }
  if (typeof callerStyle === "function") {
    // Reactive — return a thunk so the underlying widget installs an
    // effect on the merged result. The baseStyle is a static object
    // shared across calls (not deep-cloned), so spread, don't mutate.
    const thunk = () => ({ ...baseStyle, ...callerStyle() });
    return { style: thunk, ...rest };
  }
  // Static merge. Object spread: nested branches like `&:hover` are
  // shallow-replaced rather than deep-merged.
  return { style: { ...baseStyle, ...callerStyle }, ...rest };
}
