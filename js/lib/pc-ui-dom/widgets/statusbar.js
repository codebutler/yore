// Statusbar — pc-ui widget. The OS-standard footer for every app
// window (filer, write, paint, internals all use it). Replaces the
// former `<cb-statusbar>` Inert custom element + the rules in
// css/cb-window.css that styled it: chrome stamping lives here now,
// styling is inline via emotion.
//
// Public API:
//   Statusbar({
//     density?: "default" | "compact",   // "compact" trims height/padding
//     selectable?: boolean,              // makes inner text user-selectable
//     ...passthroughs (className/ref/hidden/...)
//   }, ...children)
//
// The element rendered is still `<cb-statusbar>` (an Inert custom
// element from js/components/cb-window.js) so existing tag/class
// selectors that target `cb-statusbar` keep matching — but the visual
// styling is now stamped via the recipe below, not the deleted
// css/cb-window.css block.

import { h } from "../renderer.js";

// Variant recipes — built as plain objects so they merge into the
// emotion style bag at call time.
const baseStyle = {
  display: "flex",
  alignItems: "center",
  minHeight: "26px",
  borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
  padding: "4px 10px",
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  color: "rgb(var(--c-fg) / 0.5)",
  background: "rgb(var(--c-accent) / 0.06)",
  // Status text must never wrap — a status bar that grows another row
  // pushes the rest of the chrome around and reads as broken. Truncate
  // overflow with an ellipsis instead. Flex children with their own
  // min-width:0 still get the same treatment via inheritance.
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  // Direct flex children need their own min-width:0 + overflow rule for
  // ellipsis to apply inside the flex item.
  "& > *": {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  "& a": {
    color: "rgb(var(--c-accent) / 0.85)",
    textDecoration: "underline",
  },
  "& a:hover": {
    color: "rgb(var(--c-accent))",
  },
  "@media (prefers-color-scheme: dark)": {
    borderTopColor: "rgb(var(--c-accent) / 0.25)",
    color: "rgb(var(--c-fg) / 0.85)",
    background: "rgb(var(--c-accent) / 0.05)",
  },
};

// Compact density — used by tiny chrome strips (group-subordinate
// statusbars, mini overlays). Trims the height + padding by ~30%.
const compactStyle = {
  minHeight: "20px",
  padding: "2px 8px",
  fontSize: "13px",
};

// Selectable — apps that want the statusbar text to be copy-and-pasteable
// (path display, raw IDs in Internals) opt in. Without this, the
// app-wide reset's user-select:none locks it down.
const selectableStyle = {
  userSelect: "text",
  cursor: "var(--cursor-text)",
};

/**
 * @param {{
 *   density?: "default" | "compact",
 *   selectable?: boolean,
 *   className?: string,
 *   class?: string,
 *   hidden?: boolean,
 *   ref?: (el: HTMLElement) => void,
 *   style?: any,
 * } | undefined} props
 */
export function Statusbar(props, ...children) {
  const { density, selectable, className, class: classAlias, hidden, ref, style, ...rest } = props || {};
  const merged = {
    ...baseStyle,
    ...(density === "compact" ? compactStyle : null),
    ...(selectable ? selectableStyle : null),
    ...(style || null),
  };
  // className / class still flow through the renderer (legacy
  // pass-through), so apps that want app-specific override classes
  // (`.write-status`, `.filer-status`) keep working.
  if (className) merged.className = className;
  if (classAlias) merged.class = classAlias;
  return h("cb-statusbar", { style: merged, hidden, ref, ...rest }, ...children);
}
