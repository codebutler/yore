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

import { parse, lexer, generate } from "css-tree";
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

// Parse a CSS value (right-hand-side of a declaration) into a css-tree
// `Value` AST. Returns null on parse failure and emits a warning under
// the caller's property name — the parsers below all share this.
// Returns null for non-string input too; some callers (parseTracksString)
// upgrade that null to their own typed fallback before returning.
//
// The css-tree types model `parse()` as returning a CssNode union (which
// includes oddities like AnPlusB that have no `.children`); when called
// with `context: "value"` we always get a Value, which IS a children-
// bearing node, so we narrow the return type here for downstream walks.
/**
 * @param {unknown} value
 * @param {string} propName
 * @returns {import("css-tree").Value | null}
 */
function parseValue(value, propName) {
  if (typeof value !== "string") return null;
  try {
    return /** @type {import("css-tree").Value} */ (parse(value, { context: "value" }));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${propName}' — invalid CSS value: ${value}. ${e.message}`);
    return null;
  }
}

// --- track-list parsing ---------------------------------------------------

// "1fr 120px auto" → [{kind:FR,value:1}, {kind:PX,value:120}, {kind:AUTO}]
// "repeat(3, 1fr)" → [{kind:FR,value:1}, {kind:FR,value:1}, {kind:FR,value:1}]
// "minmax(100px, 1fr)" → [{kind:MINMAX, min:{kind:PX,value:100}, max:{kind:FR,value:1}}]
//
// Returns null on lexer-validation failure (caller can decide what to do).
export function parseTracksString(value, propName = "cols") {
  // Non-string input → null (caller has the type wrong, that's a code
  // bug). Parse error on a string value → AUTO fallback (best-effort
  // for malformed user CSS).
  if (typeof value !== "string") return null;
  const ast = parseValue(value, propName);
  if (!ast) return [{ kind: AUTO }];
  // css-tree's lexer validates against the spec for `grid-template-columns` —
  // the canonical property whose grammar covers a track list.
  const match = lexer.matchProperty("grid-template-columns", ast);
  if (match.error) {
    // eslint-disable-next-line no-console
    console.warn(
      `[pc-ui-canvas] '${propName}' — invalid CSS track list: ${value}. ${match.error.message}`,
    );
    return [{ kind: AUTO }];
  }
  const tracks = [];
  for (const node of ast.children) {
    const track = nodeToTrack(node, propName);
    if (Array.isArray(track)) tracks.push(...track);
    else if (track) tracks.push(track);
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
  const ast = parseValue(value, propName);
  if (!ast) return null;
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
  for (const child of ast.children) {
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
const BORDER_STYLE_KEYWORDS = new Set([
  "none", "hidden", "dotted", "dashed", "solid",
  "double", "groove", "ridge", "inset", "outset",
]);

export function parseBorderShorthand(value, propName = "border") {
  const ast = parseValue(value, propName);
  if (!ast) return null;
  let width = null;
  let style = null;
  let color = null;
  for (const child of ast.children) {
    if (child.type === "Dimension") {
      if (child.unit === "px") width = parseFloat(child.value);
      else warnOnce(propName, child.unit, `'${child.unit}' border-width is not supported (use px)`);
    } else if (child.type === "Number") {
      // Zero-unit number → 0 width.
      width = parseFloat(child.value);
    } else if (child.type === "Identifier") {
      if (BORDER_STYLE_KEYWORDS.has(child.name)) style = child.name;
      else color = child.name; // named color (red / transparent / currentColor / ...)
    } else if (child.type === "Hash") {
      color = `#${child.value}`;
    } else if (child.type === "Function") {
      // rgb()/hsl()/color()/etc. — let css-tree round-trip back to text.
      color = generate(child);
    }
  }
  // CSS default border style is `none`. If style is missing OR is none/hidden,
  // no border paints. If width is missing but style is solid, browsers use
  // `medium` (~3px) — match that default.
  if (style == null) style = "none";
  if (width == null) width = style === "none" || style === "hidden" ? 0 : 3;
  return { width, style, color };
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
  const ast = parseValue(value, propName);
  if (!ast) return null;
  // Split the value's tokens on the `/` operator that separates the
  // horizontal radii from the vertical radii.
  const hParts = [];
  const vParts = [];
  let seenSlash = false;
  for (const child of ast.children) {
    if (child.type === "Operator" && child.value === "/") { seenSlash = true; continue; }
    const bucket = seenSlash ? vParts : hParts;
    if (child.type === "Dimension") {
      if (child.unit === "px") bucket.push({ kind: "px", value: parseFloat(child.value) });
      else { warnOnce(propName, child.unit, `'${child.unit}' radius is not supported (use px / %)`); return null; }
    } else if (child.type === "Number") {
      bucket.push({ kind: "px", value: parseFloat(child.value) });
    } else if (child.type === "Percentage") {
      bucket.push({ kind: "pct", value: parseFloat(child.value) });
    }
  }
  if (hParts.length === 0) return null;
  const xs = expandFourCorners(hParts);
  const ys = vParts.length > 0 ? expandFourCorners(vParts) : xs.slice();
  // All-zero shortcut (caller paints sharp). Only when EVERY corner
  // is a px-kind zero — percentages of unknown box dims must be
  // resolved at paint time before we can know if they collapse.
  const allZeroPx = (r) => r.every((v) => v.kind === "px" && v.value <= 0);
  if (allZeroPx(xs) && allZeroPx(ys)) return null;
  return { x: xs, y: ys };
}

// --- background shorthand -------------------------------------------------

// `background` shorthand → individual longhand declarations. CSS-tree's
// `lexer.matchProperty("background", ast)` validates the value against
// the spec grammar and returns an annotated match tree where each node
// carries its grammar role (Type/bg-image, Type/bg-position,
// Type/bg-size, Type/repeat-style, Type/attachment, Type/box for
// origin/clip, Property/background-color). We walk the matched tree
// and bucket the underlying AST tokens by role, then string-serialize
// each bucket back via css-tree's generate() so paint reads them as
// regular longhand values (no shorthand-aware code in paint).
//
// Multi-layer (comma-separated layers) is not yet supported — the
// adapter takes the first layer and warns. The final-layer background
// color is preserved either way (it's at the comma-tail).
//
// Returns an object whose keys are camelCased longhand property names,
// with each value the source text of the matched grammar group (e.g.
// `{ backgroundImage: "url(foo.png)", backgroundPosition: "50% 50%",
//    backgroundSize: "cover", backgroundRepeat: "no-repeat", ... }`).
// Slots the shorthand didn't set are omitted (NOT set to their CSS
// initial values — leaving the cascade to fill them in is more
// faithful to how a browser merges shorthand + later longhand
// declarations).
export function expandBackgroundShorthand(value, propName = "background") {
  const ast = parseValue(value, propName);
  if (!ast) return null;
  // matchProperty needs a value AST. parseValue returns a Value node;
  // that's what the API expects. @types/css-tree v2 doesn't surface
  // `.matched` (the annotated match tree) on the result, so we narrow
  // the result type to access it.
  const match = /** @type {any} */ (
    lexer.matchProperty("background", /** @type {any} */ (ast))
  );
  if (match.error) {
    // eslint-disable-next-line no-console
    console.warn(
      `[pc-ui-canvas] '${propName}' — invalid CSS background: ${value}. ${match.error.message}`,
    );
    return null;
  }

  /** Per-role buckets of underlying AST leaves (for re-serialization). */
  const buckets = {
    "bg-image": null,
    "bg-position": null,
    "bg-size": null,
    "repeat-style": null,
    attachment: null,
    "box-1": null, // first <box> in source order
    "box-2": null, // second <box> in source order
    color: null,
  };
  let boxOrder = 0;

  walkMatched(match.matched, (typedNode, role) => {
    switch (role) {
      case "bg-image":
        buckets["bg-image"] = collectLeafNodes(typedNode);
        return true;
      case "bg-position":
        buckets["bg-position"] = collectLeafNodes(typedNode);
        return true;
      case "bg-size":
        buckets["bg-size"] = collectLeafNodes(typedNode);
        return true;
      case "repeat-style":
        buckets["repeat-style"] = collectLeafNodes(typedNode);
        return true;
      case "attachment":
        buckets.attachment = collectLeafNodes(typedNode);
        return true;
      case "box":
        // First <box> = background-origin, second = background-clip
        // (per CSS-backgrounds-3). Single box → both get it.
        if (boxOrder === 0) buckets["box-1"] = collectLeafNodes(typedNode);
        else buckets["box-2"] = collectLeafNodes(typedNode);
        boxOrder++;
        return true;
      default:
        return false;
    }
  });

  // Color is matched under the Property/background-color role, not Type.
  walkMatched(match.matched, (typedNode, role, isProperty) => {
    if (isProperty && role === "background-color") {
      buckets.color = collectLeafNodes(typedNode);
      return true;
    }
    return false;
  });

  const out = {};
  if (buckets["bg-image"]) out["background-image"] = stringifyLeaves(buckets["bg-image"]);
  if (buckets["bg-position"]) out["background-position"] = stringifyLeaves(buckets["bg-position"]);
  if (buckets["bg-size"]) out["background-size"] = stringifyLeaves(buckets["bg-size"]);
  if (buckets["repeat-style"]) out["background-repeat"] = stringifyLeaves(buckets["repeat-style"]);
  if (buckets.attachment) out["background-attachment"] = stringifyLeaves(buckets.attachment);
  if (buckets["box-1"]) {
    out["background-origin"] = stringifyLeaves(buckets["box-1"]);
    // CSS shorthand: single <box> → both origin and clip get it.
    out["background-clip"] = buckets["box-2"]
      ? stringifyLeaves(buckets["box-2"])
      : out["background-origin"];
  }
  if (buckets.color) out["background-color"] = stringifyLeaves(buckets.color);
  return out;
}

// Walk css-tree's matchProperty result. The matched tree is shaped:
//   { syntax?: {type, name|value}, node?, match?: [...] }
// — typed wrappers carry `syntax`, leaves carry an AST `node` (often
// without their own `syntax`), and internal nodes carry `match` for
// children. The visitor receives (subtree, syntaxName|null, isProperty)
// and may return true to STOP descending into that subtree (used to
// avoid double-bucketing sub-types of bg-image like <image>, <url>).
function walkMatched(matched, visit) {
  if (!matched) return;
  const sy = matched.syntax;
  const stop = visit(
    matched,
    sy ? sy.name || sy.value || null : null,
    sy ? sy.type === "Property" : false,
  );
  if (stop) return;
  if (matched.match) {
    for (const child of matched.match) walkMatched(child, visit);
  }
}

// Collect every leaf AST `.node` reachable under a matched subtree, in
// document order. These are the actual css-tree AST tokens for the
// matched grammar group — handing them to stringifyLeaves re-emits
// the original source for that group via css-tree's generate().
function collectLeafNodes(matched) {
  const out = [];
  walkMatched(matched, (m) => {
    if (m.node) {
      out.push(m.node);
      return true;
    }
    return false;
  });
  return out;
}

// Re-serialize a list of AST leaves as one CSS value string. We
// synthesize a Value node so generate() inserts whitespace between
// adjacent tokens the way it would for a freshly-parsed value.
function stringifyLeaves(leaves) {
  if (!leaves || leaves.length === 0) return null;
  return generate({ type: "Value", children: /** @type {any} */ (leaves), loc: null });
}

// --- background-repeat ----------------------------------------------------

// `<repeat-style>` = repeat-x | repeat-y | [repeat | no-repeat | space | round]{1,2}
// Returns { x, y } where each is one of "repeat" / "no-repeat" / "space" / "round".
// The two-axis shorthands repeat-x / repeat-y expand to (repeat, no-repeat)
// and (no-repeat, repeat) respectively. A single value applies to both axes.
export function parseBackgroundRepeat(value, propName = "background-repeat") {
  const ast = parseValue(value, propName);
  if (!ast) return { x: "repeat", y: "repeat" };
  const tokens = [];
  for (const child of ast.children) {
    if (child.type === "Identifier") tokens.push(child.name);
  }
  if (tokens.length === 0) return { x: "repeat", y: "repeat" };
  if (tokens[0] === "repeat-x") return { x: "repeat", y: "no-repeat" };
  if (tokens[0] === "repeat-y") return { x: "no-repeat", y: "repeat" };
  const x = tokens[0];
  const y = tokens[1] || tokens[0];
  return { x, y };
}

// --- background-position --------------------------------------------------

// Parse `background-position` to { x, y } where each is either a number of
// pixels (offset from the START of the axis — TL after sign-flip), or a
// percentage value (numeric, e.g. 50 for "50%"). Keywords resolve to %ages:
// left/top = 0%, center = 50%, right/bottom = 100%.
//
// Supports 1, 2 length/percentage/keyword tokens (4-token "edge offset"
// syntax is rarer and TODO).
const POS_KEYWORDS_X = { left: 0, center: 50, right: 100 };
const POS_KEYWORDS_Y = { top: 0, center: 50, bottom: 100 };

function readPos(tok, axis) {
  if (!tok) return { kind: "pct", value: axis === "x" ? 0 : 50 };
  if (tok.type === "Percentage") return { kind: "pct", value: parseFloat(tok.value) };
  if (tok.type === "Dimension" && tok.unit === "px") {
    return { kind: "px", value: parseFloat(tok.value) };
  }
  if (tok.type === "Number") return { kind: "px", value: parseFloat(tok.value) };
  if (tok.type === "Identifier") {
    const table = axis === "x" ? POS_KEYWORDS_X : POS_KEYWORDS_Y;
    if (tok.name in table) return { kind: "pct", value: table[tok.name] };
    if (tok.name === "center") return { kind: "pct", value: 50 };
  }
  return null;
}

export function parseBackgroundPosition(value, propName = "background-position") {
  const ast = parseValue(value, propName);
  if (!ast) return { x: { kind: "pct", value: 0 }, y: { kind: "pct", value: 0 } };
  const tokens = [];
  for (const child of ast.children) {
    if (
      child.type === "Identifier" ||
      child.type === "Percentage" ||
      child.type === "Dimension" ||
      child.type === "Number"
    ) {
      tokens.push(child);
    }
  }
  // Identifier tokens identify which axis they belong to; numeric tokens
  // fall in the next available axis position-style.
  let xTok = null;
  let yTok = null;
  for (const t of tokens) {
    if (t.type === "Identifier") {
      if (t.name in POS_KEYWORDS_X && xTok == null && !(t.name in POS_KEYWORDS_Y && yTok != null)) {
        xTok = t;
      } else if (t.name in POS_KEYWORDS_Y && yTok == null) {
        yTok = t;
      } else if (t.name === "center") {
        if (!xTok) xTok = t;
        else if (!yTok) yTok = t;
      }
    } else {
      if (!xTok) xTok = t;
      else if (!yTok) yTok = t;
    }
  }
  return {
    x: readPos(xTok, "x") || { kind: "pct", value: 0 },
    y: readPos(yTok, "y") || { kind: "pct", value: 50 },
  };
}

// --- background-size ------------------------------------------------------

// Parse `background-size` to one of:
//   { kind: "cover" }
//   { kind: "contain" }
//   { w: <px|pct|"auto">, h: <px|pct|"auto"> }
// Where each dimension is { kind: "px"|"pct"|"auto", value? }.
function readSize(tok) {
  if (!tok) return { kind: "auto" };
  if (tok.type === "Identifier" && tok.name === "auto") return { kind: "auto" };
  if (tok.type === "Percentage") return { kind: "pct", value: parseFloat(tok.value) };
  if (tok.type === "Dimension" && tok.unit === "px") {
    return { kind: "px", value: parseFloat(tok.value) };
  }
  if (tok.type === "Number") return { kind: "px", value: parseFloat(tok.value) };
  return { kind: "auto" };
}

export function parseBackgroundSize(value, propName = "background-size") {
  const ast = parseValue(value, propName);
  if (!ast) return { w: { kind: "auto" }, h: { kind: "auto" } };
  // Single keyword: cover or contain.
  for (const child of ast.children) {
    if (child.type === "Identifier") {
      if (child.name === "cover") return { kind: "cover" };
      if (child.name === "contain") return { kind: "contain" };
    }
  }
  const tokens = [];
  for (const child of ast.children) {
    if (
      child.type === "Identifier" ||
      child.type === "Percentage" ||
      child.type === "Dimension" ||
      child.type === "Number"
    ) {
      tokens.push(child);
    }
  }
  return {
    w: readSize(tokens[0]) || { kind: "auto" },
    h: readSize(tokens[1]) || { kind: "auto" },
  };
}

// --- gradients ------------------------------------------------------------

// Parse a `linear-gradient(...)` value into a struct paint can hand
// to Skia's Shader.MakeLinearGradient. Returns:
//   { angle, stops: [{color, position}, ...] }
// where `angle` is the CSS angle in degrees (0 = "to top", 90 = "to
// right", clockwise), `color` is the CSS color string (paint
// resolves via parseRgbColor), and `position` is a number 0..1 or
// null (to be auto-distributed at paint time per CSS-images-3 §3.5).
//
// Accepts:
//   linear-gradient(red, blue)
//   linear-gradient(45deg, red, blue)
//   linear-gradient(to right, red, blue)
//   linear-gradient(to bottom right, red, blue)
//   linear-gradient(red 0%, blue 100%)
//   linear-gradient(red, green 50%, blue)
//
// Returns null for non-linear-gradient values or parse failure.
export function parseLinearGradient(value, propName = "linear-gradient") {
  if (typeof value !== "string") return null;
  const m = value.match(/^\s*(repeating-)?linear-gradient\s*\(/i);
  if (!m) return null;
  const repeating = !!m[1];
  // css-tree parses the whole function for us.
  const ast = parseValue(value, propName);
  if (!ast) return null;
  // Expect a single Function node named "linear-gradient" (or
  // "repeating-linear-gradient") wrapping the args.
  let fn = null;
  for (const child of ast.children) {
    if (child.type === "Function" && /^repeating-linear-gradient$|^linear-gradient$/i.test(child.name)) {
      fn = child;
      break;
    }
  }
  if (!fn) return null;
  // Split args on top-level commas.
  const groups = [[]];
  fn.children?.forEach((c) => {
    if (c.type === "Operator" && c.value === ",") groups.push([]);
    else groups[groups.length - 1].push(c);
  });
  let angle = 180; // default = "to bottom"
  let stopsStartAt = 0;
  if (groups.length > 0) {
    const first = groups[0];
    const angleOrDir = readLinearGradientDirection(first);
    if (angleOrDir != null) {
      angle = angleOrDir;
      stopsStartAt = 1;
    }
  }
  const stops = [];
  for (let i = stopsStartAt; i < groups.length; i++) {
    const stop = readColorStop(groups[i]);
    if (stop) stops.push(stop);
  }
  if (stops.length < 2) return null;
  return { angle, stops, repeating };
}

function readLinearGradientDirection(tokens) {
  // `<angle>` form: single Dimension with angle unit, or Number 0.
  if (tokens.length === 1) {
    const t = tokens[0];
    if (t.type === "Dimension") {
      const v = parseFloat(t.value);
      switch (t.unit) {
        case "deg": return v;
        case "rad": return v * 180 / Math.PI;
        case "turn": return v * 360;
        case "grad": return v * 0.9;
      }
    }
    if (t.type === "Number" && parseFloat(t.value) === 0) return 0;
    return null;
  }
  // `to <side-or-corner>` form: identifiers "to" then 1-2 sides.
  if (tokens[0]?.type === "Identifier" && tokens[0].name === "to") {
    const sides = tokens.slice(1).filter((t) => t.type === "Identifier").map((t) => t.name);
    // Map each side combination to an angle. CSS-images-3 §3.1.
    const key = sides.sort().join(" ");
    const TABLE = {
      "top": 0,
      "right": 90,
      "bottom": 180,
      "left": 270,
      "right top": 45,
      "right bottom": 135,
      "bottom left": 225,
      "left top": 315,
    };
    return TABLE[key] ?? null;
  }
  return null;
}

function readColorStop(tokens) {
  // Color is the first non-position token; positions are
  // Dimension(px), Percentage, or Number. We accept at most one
  // position per stop (multi-position stops collapse).
  let color = null;
  let position = null;
  for (const t of tokens) {
    if (t.type === "Identifier") {
      // Could be a named color or a CSS keyword. Defer to caller's
      // resolver — we just pass the source identifier through.
      if (!color) color = t.name;
    } else if (t.type === "Hash") {
      color = `#${t.value}`;
    } else if (t.type === "Function") {
      // rgb()/hsl()/color()/etc.
      color = generate(t);
    } else if (t.type === "Percentage") {
      const v = parseFloat(t.value) / 100;
      if (position == null) position = v;
    } else if (t.type === "Dimension" && t.unit === "px") {
      // Stop expressed in px — paint resolves against gradient line
      // length. Encode as { px: <number> } to mark.
      if (position == null) position = { px: parseFloat(t.value) };
    } else if (t.type === "Number") {
      if (position == null) position = parseFloat(t.value);
    }
  }
  if (!color) return null;
  return { color, position };
}

// --- gap parsing ----------------------------------------------------------

// "8" / "8px" / "8px 12px" → number or {x, y}
export function parseGapString(value, propName = "gap") {
  const ast = parseValue(value, propName);
  if (!ast) return null;
  const lens = [];
  for (const child of ast.children) {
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
