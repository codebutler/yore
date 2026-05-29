// Canvas-side CSS string parser. The canvas backend must run without
// the browser's CSS parser (target: future non-browser renderers like
// SDL/Skia). We vendor css-tree for full CSS-spec parsing + lexer
// validation, then walk the AST into the structured forms our Yoga
// binding consumes.
//
// For features Yoga's fork can't honor (min-content/max-content,
// fit-content, [line-name], subgrid, calc, var(...) not coming from
// pc-ui's token system), we warn once with the prop name + feature
// and fall back to a sensible default (auto / span 1).

import { parse, lexer } from "css-tree";
import { FR, PX, PERCENT, MINMAX, AUTO } from "../pc-ui-recipes/grid.js";

const warned = new Set();
function warnOnce(propName, feature, detail) {
  const key = `${propName}:${feature}`;
  if (warned.has(key)) return;
  warned.add(key);
  // eslint-disable-next-line no-console
  console.warn(
    `[pc-ui-canvas] '${propName}' — '${feature}' is not honored on the canvas backend (${detail}). Falling back to a default.`,
  );
}

// --- track-list parsing ---------------------------------------------------

// "1fr 120px auto" → [{kind:FR,value:1}, {kind:PX,value:120}, {kind:AUTO}]
// "repeat(3, 1fr)" → [{kind:FR,value:1}, {kind:FR,value:1}, {kind:FR,value:1}]
// "minmax(100px, 1fr)" → [{kind:MINMAX, min:{kind:PX,value:100}, max:{kind:FR,value:1}}]
//
// Returns null on lexer-validation failure (caller can decide what to do).
export function parseTracksString(value, propName = "cols") {
  if (typeof value !== "string") return null;

  // css-tree's lexer validates against the spec for the property name.
  // We borrow `grid-template-columns` — it's the canonical property
  // whose grammar covers a track list.
  let ast;
  try {
    ast = parse(value, { context: "value" });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${propName}' — invalid CSS track list: ${value}. ${e.message}`);
    return [{ kind: AUTO }];
  }
  const match = lexer.matchProperty("grid-template-columns", ast);
  if (match.error) {
    // eslint-disable-next-line no-console
    console.warn(
      `[pc-ui-canvas] '${propName}' — invalid CSS track list: ${value}. ${match.error.message}`,
    );
    return [{ kind: AUTO }];
  }

  // Walk the top-level children of the Value node and collect tracks.
  const tracks = [];
  for (const node of /** @type {any} */ (ast).children) {
    const track = nodeToTrack(node, propName);
    if (Array.isArray(track)) tracks.push(...track);
    else if (track) tracks.push(track);
    // Whitespace nodes are filtered automatically by css-tree's Value
    // children (it doesn't include them as separate items in the list).
  }
  return tracks.length > 0 ? tracks : [{ kind: AUTO }];
}

function nodeToTrack(node, propName) {
  switch (node.type) {
    case "Dimension": {
      const v = parseFloat(node.value);
      if (node.unit === "fr") return { kind: FR, value: v };
      if (node.unit === "px") return { kind: PX, value: v };
      if (node.unit === "%") return { kind: PERCENT, value: v };
      warnOnce(propName, node.unit, `unit '${node.unit}' is not supported`);
      return { kind: AUTO };
    }
    case "Percentage": {
      return { kind: PERCENT, value: parseFloat(node.value) };
    }
    case "Number": {
      // Bare number — interpret as fr (matches our `cols: 4` shorthand).
      return { kind: FR, value: parseFloat(node.value) };
    }
    case "Identifier": {
      if (node.name === "auto") return { kind: AUTO };
      if (node.name === "min-content" || node.name === "max-content") {
        warnOnce(propName, node.name, "Yoga has no <intrinsic-size> equivalent");
        return { kind: AUTO };
      }
      warnOnce(propName, node.name, `identifier '${node.name}' is not recognized`);
      return { kind: AUTO };
    }
    case "Function": {
      switch (node.name) {
        case "minmax": {
          const args = functionArgs(node);
          if (args.length !== 2) return { kind: AUTO };
          return {
            kind: MINMAX,
            min: nodeToTrack(args[0], propName),
            max: nodeToTrack(args[1], propName),
          };
        }
        case "repeat": {
          const args = functionArgs(node);
          if (args.length < 2) return { kind: AUTO };
          const count = args[0];
          if (count.type !== "Number") {
            warnOnce(propName, `repeat(${count.type})`, "only fixed repeat counts are honored");
            return { kind: AUTO };
          }
          const n = parseInt(count.value, 10);
          // Remaining args are the track list to repeat.
          const inner = [];
          for (let i = 1; i < args.length; i++) {
            const t = nodeToTrack(args[i], propName);
            if (Array.isArray(t)) inner.push(...t);
            else if (t) inner.push(t);
          }
          const out = [];
          for (let i = 0; i < n; i++) for (const t of inner) out.push(t);
          return out;
        }
        case "fit-content":
          warnOnce(propName, "fit-content()", "Yoga has no fit-content equivalent");
          return { kind: AUTO };
        case "calc":
          warnOnce(propName, "calc()", "Yoga doesn't evaluate arithmetic expressions");
          return { kind: AUTO };
        case "var":
          warnOnce(propName, "var(...)", "use pc-ui token helpers instead");
          return { kind: AUTO };
        default:
          warnOnce(propName, `${node.name}()`, "function is not supported");
          return { kind: AUTO };
      }
    }
    case "Brackets":
      // [line-name] — Yoga has no named lines.
      warnOnce(propName, "[line-name]", "Yoga has no named grid lines");
      return null;
    default:
      return null;
  }
}

// Extract comma-separated args from a Function node, with whitespace
// implicit children flattened back into individual nodes for our walker.
// css-tree returns a List of Nodes — commas are 'Operator' nodes with
// value: ','. Spaces are stripped.
function functionArgs(fnNode) {
  const groups = [[]];
  for (const child of /** @type {any} */ (fnNode).children) {
    if (child.type === "Operator" && child.value === ",") groups.push([]);
    else groups[groups.length - 1].push(child);
  }
  // Each group should normally have a single semantic node; if a group
  // has multiple (e.g., a tracklist inside repeat()), we return the first
  // node directly when there's one, or wrap into a synthetic list.
  return groups.map((g) => (g.length === 1 ? g[0] : { type: "_Group", children: g }));
}

// --- placement parsing ----------------------------------------------------

// "2 / span 3" → { start: 2, span: 3 }
// "2 / 4"      → { start: 2, end: 4 }
// "span 2"     → { span: 2 }
// "1"          → { start: 1 }
// "auto"       → null (use Yoga default)
export function parsePlacementString(value, propName = "gridCol") {
  if (typeof value !== "string") return null;

  let ast;
  try {
    ast = parse(value, { context: "value" });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${propName}' — invalid CSS placement: ${value}. ${e.message}`);
    return null;
  }
  const match = lexer.matchProperty("grid-column", ast);
  if (match.error) {
    // eslint-disable-next-line no-console
    console.warn(
      `[pc-ui-canvas] '${propName}' — invalid CSS placement: ${value}. ${match.error.message}`,
    );
    return null;
  }

  // Split on '/' (an Operator node with value '/').
  const sides = [[]];
  for (const child of /** @type {any} */ (ast).children) {
    if (child.type === "Operator" && child.value === "/") sides.push([]);
    else sides[sides.length - 1].push(child);
  }
  if (sides.length === 0) return null;

  const parseSide = (nodes) => {
    let span = null;
    let line = null;
    for (const n of nodes) {
      if (n.type === "Identifier" && n.name === "span") span = 1;
      else if (n.type === "Identifier" && n.name === "auto") {
        /* nothing — auto */
      } else if (n.type === "Number") {
        if (span != null) span = parseInt(n.value, 10);
        else line = parseInt(n.value, 10);
      } else if (n.type === "Identifier") {
        warnOnce(propName, n.name, "grid-line identifiers (custom-ident) are not supported");
      }
    }
    return { line, span };
  };

  const start = parseSide(sides[0]);
  const end = sides[1] ? parseSide(sides[1]) : null;

  const out = {};
  if (start.line != null) out.start = start.line;
  if (start.span != null) {
    // "span N" on the start half means span (with no explicit start line).
    out.span = start.span;
  }
  if (end) {
    if (end.span != null) out.span = end.span;
    else if (end.line != null) out.end = end.line;
  }
  return Object.keys(out).length > 0 ? out : null;
}

// --- border shorthand -----------------------------------------------------

// `border: <line-width> || <line-style> || <color>` in any order.
// Returns { width, style, color } or null. We don't paint stroke
// styles other than `solid` (dashed/dotted/double would need
// PathEffect work), but we still surface the style so paint.js can
// decide whether to draw at all.
export function parseBorderShorthand(value, propName = "border") {
  if (typeof value !== "string") return null;
  let ast;
  try {
    ast = parse(value, { context: "value" });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${propName}' — invalid CSS border: ${value}. ${e.message}`);
    return null;
  }
  const STYLE_KEYWORDS = new Set([
    "none", "hidden", "dotted", "dashed", "solid",
    "double", "groove", "ridge", "inset", "outset",
  ]);
  let width = null;
  let style = null;
  let color = null;
  for (const child of /** @type {any} */ (ast).children) {
    if (child.type === "Dimension") {
      if (child.unit === "px") width = parseFloat(child.value);
      else warnOnce(propName, child.unit, `'${child.unit}' border-width is not supported (use px)`);
    } else if (child.type === "Number") {
      // Zero-unit number → 0 width.
      width = parseFloat(child.value);
    } else if (child.type === "Identifier") {
      if (STYLE_KEYWORDS.has(child.name)) style = child.name;
      else color = child.name; // named color (red / transparent / currentColor / ...)
    } else if (child.type === "Hash") {
      color = `#${child.value}`;
    } else if (child.type === "Function") {
      // rgb(), rgba(), hsl(), hsla(), color() — reconstruct the call.
      color = stringifyFunctionToken(child);
    }
  }
  // CSS default border style is `none`. If style is missing OR is none/hidden,
  // no border paints. If width is missing but style is solid, browsers use
  // `medium` (~3px) — match that default.
  if (style == null) style = "none";
  if (width == null) width = style === "none" || style === "hidden" ? 0 : 3;
  return { width, style, color };
}

// Reconstruct a css-tree Function node back to its source text. Used
// when we need to hand the color value off to our own rgb parser.
function stringifyFunctionToken(node) {
  let inner = "";
  node.children?.forEach((c) => {
    if (c.type === "Identifier") inner += c.name;
    else if (c.type === "Number") inner += c.value;
    else if (c.type === "Dimension") inner += c.value + c.unit;
    else if (c.type === "Percentage") inner += c.value + "%";
    else if (c.type === "Hash") inner += "#" + c.value;
    else if (c.type === "Operator") inner += c.value;
    else if (c.type === "WhiteSpace") inner += " ";
    else if (c.type === "String") inner += `"${c.value}"`;
  });
  return `${node.name}(${inner.trim()})`;
}

// --- border-radius parsing ------------------------------------------------

// `border-radius` shorthand, per CSS-backgrounds-3 §5.5:
//   1-4 horizontal radii, optionally a `/` and 1-4 vertical radii.
//   Each radius is a <length-percentage>; we only honor px (and 0).
// Returns { x: [TL, TR, BR, BL], y: [TL, TR, BR, BL] } in px, or null
// when all corners are zero (caller paints sharp).
function expandFourCorners(parts) {
  switch (parts.length) {
    case 1: return [parts[0], parts[0], parts[0], parts[0]];
    case 2: return [parts[0], parts[1], parts[0], parts[1]];
    case 3: return [parts[0], parts[1], parts[2], parts[1]];
    default: return [parts[0], parts[1], parts[2], parts[3]];
  }
}

export function parseBorderRadiusShorthand(value, propName = "border-radius") {
  if (typeof value !== "string") return null;
  let ast;
  try {
    ast = parse(value, { context: "value" });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${propName}' — invalid CSS border-radius: ${value}. ${e.message}`);
    return null;
  }
  // Split the value's tokens on the `/` operator that separates the
  // horizontal radii from the vertical radii.
  const hParts = [];
  const vParts = [];
  let seenSlash = false;
  for (const child of /** @type {any} */ (ast).children) {
    if (child.type === "Operator" && child.value === "/") { seenSlash = true; continue; }
    const bucket = seenSlash ? vParts : hParts;
    if (child.type === "Dimension") {
      if (child.unit === "px") bucket.push(parseFloat(child.value));
      else { warnOnce(propName, child.unit, `'${child.unit}' radius is not supported (use px)`); return null; }
    } else if (child.type === "Number") {
      bucket.push(parseFloat(child.value));
    } else if (child.type === "Percentage") {
      warnOnce(propName, "%", "percentage border-radius is not supported (use px)");
      return null;
    }
  }
  if (hParts.length === 0) return null;
  const xs = expandFourCorners(hParts);
  const ys = vParts.length > 0 ? expandFourCorners(vParts) : xs.slice();
  if (xs.every((v) => v <= 0) && ys.every((v) => v <= 0)) return null;
  return { x: xs, y: ys };
}

// --- gap parsing ----------------------------------------------------------

// "8" / "8px" / "8px 12px" → number or {x, y}
export function parseGapString(value, propName = "gap") {
  if (typeof value !== "string") return null;
  let ast;
  try {
    ast = parse(value, { context: "value" });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${propName}' — invalid CSS gap: ${value}. ${e.message}`);
    return null;
  }
  const lens = [];
  for (const child of /** @type {any} */ (ast).children) {
    if (child.type === "Dimension" || child.type === "Number") {
      const v = parseFloat(child.value);
      if (child.type === "Number" || child.unit === "px") lens.push(v);
      else {
        warnOnce(propName, child.unit, `'${child.unit}' gap is not supported (use px)`);
        return null;
      }
    }
  }
  if (lens.length === 0) return null;
  if (lens.length === 1) return lens[0];
  return { x: lens[1], y: lens[0] };
}
