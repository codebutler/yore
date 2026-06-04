// pc-ui v2 convention linter. Enforces authoring rules that the DOM-ban linter
// (lint-dom-ban.mjs) does not cover. Accepts optional file-path args:
//
//   node scripts/lint-conventions.mjs <paths...>
//
// When paths are supplied only those files are checked; no args = full tree scan
// of js/apps/ + js/lib/pc-ui*/ + js/lib/pc-os*/. Skips js/types/*.d.ts.
//
// Rules:
//   R1 (hard) — local signal wrapper / createSignal as-cast: a file in the
//     pc-ui or apps scope calls createSignal without a type-argument AND without
//     a typed variable declaration to constrain it. Catches the pre-solid.d.ts
//     pattern where devs added a redundant wrapper or `as Signal<T>` cast.
//     (After Task 1 this is informational scaffolding — the cast form is the
//     tell; the wrapper form is the tell.)
//   R3 (hard) — hardcoded month/weekday string arrays with ≥7 string literals.
//     Use Intl.DateTimeFormat instead.
//   R5 (warn) — loose *_STYLE / *Style StyleObject const at module scope in
//     widget/chrome .tsx files. Should be a recipe().
//   R6 (hard) — a JSX widget constructor called in call-expression form rather
//     than JSX syntax (Box({...}), Label({...})) in a .tsx file.
//   R7 (hard) — post-hoc spec.attrs= mutation (mirrors the report-only (a)
//     rule in lint-dom-ban but is hard here for new code in spec scope).
//   R10 (warn) — comment contains a history/narration marker: "was X" /
//     "(was " / "DEAD CSS" / "Lessons-from-v1" / "Phase N" (digit tag) /
//     "the legacy path was removed". Comments must be present-tense current-
//     behavior only. Warning (not hard error) — the sweep can't catch 100%
//     of subjective cases and we don't want CI flapping on judgment calls.
//     Applies to the same scope as the other rules (js/apps/, js/lib/pc-ui*/,
//     js/lib/pc-os*/, js/system/).
//
// Exit 1 if any hard-rule (R1/R3/R6/R7) finding exists.
// Exit 0 if only warnings (R5/R10).
import ts from "typescript";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";

// ── Scope filters ─────────────────────────────────────────────────────────────

function isTypeDecl(file) {
  return file.endsWith(".d.ts");
}

function normPath(file) {
  return file.split(sep).join("/");
}

function isConventionScope(file) {
  const f = normPath(file);
  if (isTypeDecl(f)) return false;
  return (
    f.includes("js/apps/") ||
    f.includes("js/chrome/") ||
    f.includes("js/ui/") ||
    // The migrated renderer + capability impls are held to v2 conventions; the
    // boot bridge (js/runtime/boot) and host-realm chrome pending compartment
    // rewrite (js/runtime/chrome-host) are infrastructure/legacy and are not.
    f.includes("js/runtime/renderer/") ||
    f.includes("js/runtime/capabilities/")
  );
}

function isWidgetFile(file) {
  const f = normPath(file);
  return (
    f.endsWith(".tsx") &&
    (f.includes("js/ui/") || f.includes("js/runtime/") || f.includes("js/chrome/"))
  );
}

function isTestFile(file) {
  const f = normPath(file);
  return f.endsWith(".test.ts") || f.endsWith(".test.tsx");
}

// ── Known widget names (R6) ───────────────────────────────────────────────────
// These are the pc-ui widget constructors that must be called as JSX, not as
// function calls. This list covers the Phase-1/2 widget surface; extend as
// widgets are added.
const WIDGET_NAMES = new Set([
  "Box", "Text", "Image", "Canvas", "Input", "TextArea", "Checkbox", "Radio",
  "Range", "NativeSelect", "FileInput",
  "VStack", "HStack", "Grid",
  "Label", "Icon", "Button", "Tooltip", "TooltipBubble",
  "Statusbar", "Sidebar", "SidebarSection", "SidebarItem",
  "Toolbar", "ToolButton", "ListTile", "ListView", "FolderView", "PathBar",
  "Table", "Spreadsheet", "Progress", "Tree", "FormField",
  "Autocomplete", "TokenField", "Identicon",
  "TextField", "Slider", "Select", "TimePicker",
  "Badge", "Banner", "Chip",
  "Card", "Expander", "Splitter", "Divider",
  "Menu", "ContextMenu", "Popover", "Tabs", "Tab",
  "Empty", "Img", "Video", "CodeEditor", "RichTextEditor", "Webview",
  "Window", "AppRoot", "Dialog", "DocumentWindow",
]);

// ── Parse helpers ─────────────────────────────────────────────────────────────

function parse(code, filePath) {
  return ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

// ── Rule implementations ──────────────────────────────────────────────────────

/**
 * R1: createSignal called without a type argument in a typed context.
 * The tell is `createSignal(x) as Signal<T>` or a `let sig: Signal<T>` that
 * is assigned a bare `createSignal(x)` — the as-cast form is the most common
 * pre-solid.d.ts escape. After Task 1 createSignal is fully generic; the cast
 * is redundant and the wrapper is dead. Hard rule.
 */
function checkR1(sf, findings, filePath) {
  function walk(node) {
    // Detect: `<expr> as Signal<...>` where expr calls createSignal.
    if (
      ts.isAsExpression(node) &&
      node.type &&
      ts.isTypeReferenceNode(node.type) &&
      ts.isIdentifier(node.type.typeName) &&
      node.type.typeName.text === "Signal" &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "createSignal"
    ) {
      findings.push({
        rule: "R1",
        severity: "error",
        file: filePath,
        line: lineOf(sf, node),
        message: `createSignal cast 'as Signal<T>' is redundant — solid.d.ts now types it generically`,
      });
    }
    // Detect: a wrapper function named *Signal or *signal that only calls createSignal.
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      /[Ss]ignal$/.test(node.name.text)
    ) {
      const body = ts.isFunctionDeclaration(node) ? node.body : undefined;
      const init = ts.isVariableDeclaration(node) ? node.initializer : undefined;
      const fnBody = body ?? (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? (init.body) : undefined);
      if (fnBody && ts.isBlock(fnBody)) {
        const stmts = fnBody.statements;
        if (
          stmts.length === 1 &&
          ts.isReturnStatement(stmts[0]) &&
          stmts[0].expression &&
          ts.isCallExpression(stmts[0].expression) &&
          ts.isIdentifier(stmts[0].expression.expression) &&
          stmts[0].expression.expression.text === "createSignal"
        ) {
          findings.push({
            rule: "R1",
            severity: "error",
            file: filePath,
            line: lineOf(sf, node),
            message: `local createSignal wrapper '${node.name.text}' is redundant — use createSignal directly with its generic type`,
          });
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
}

// Calendar-name heuristic: a string whose value consists solely of ASCII
// letters (no digits, hyphens, parens, spaces) and is ≤12 chars — matches
// month/weekday names ("S", "Jan", "January") but not color strings
// ("rgb(31,95,191)"), icon names ("settings-cog"), or TypeScript variant
// strings in arrays whose variable name does NOT include a calendar keyword.
const CALENDAR_VAR_RE = /month|week|day|dow|calendar/i;
function isCalendarString(text) {
  return /^[A-Za-z]{1,12}$/.test(text);
}

/**
 * R3: Module-scope array of ≥7 calendar-name strings (month/weekday). Catches
 * hardcoded month/weekday literal arrays that should use Intl.DateTimeFormat.
 * Narrowed to only fire when EITHER the variable name contains a calendar
 * keyword (month/week/day/dow/calendar) OR ALL string elements look like
 * calendar names (ASCII-letters-only, ≤12 chars). Game color arrays,
 * icon-name arrays, and typed-union variant arrays are exempt.
 * Hard rule.
 */
function checkR3(sf, findings, filePath) {
  if (isTestFile(filePath)) return;
  function walk(node) {
    if (ts.isArrayLiteralExpression(node)) {
      const strElems = node.elements.filter((e) => ts.isStringLiteral(e));
      if (strElems.length >= 7) {
        const p = node.parent;
        const isModuleLevel =
          ts.isVariableDeclaration(p) ||
          (ts.isPropertyAssignment(p) &&
            ts.isVariableDeclaration(p.parent?.parent ?? {}));
        // Narrow: only flag when variable name suggests calendar data OR ALL
        // string values look like calendar names (pure ASCII letters, ≤12 chars).
        // Guarded (not early-returned) so the walk always recurses into children.
        let varName = "";
        if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
          varName = p.name.text;
        }
        const hasCalendarVarName = CALENDAR_VAR_RE.test(varName);
        // Calendar arrays have exactly 7 (days of week) or 12 (months) elements.
        const isCalendarSize = strElems.length === 7 || strElems.length === 12;
        const allLookLikeCalendarNames = isCalendarSize && strElems.every(
          (e) => isCalendarString(e.text),
        );
        if (isModuleLevel && (hasCalendarVarName || allLookLikeCalendarNames)) {
          findings.push({
            rule: "R3",
            severity: "error",
            file: filePath,
            line: lineOf(sf, node),
            message: `hardcoded string array with ${strElems.length} elements — use Intl.DateTimeFormat for month/weekday names`,
          });
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
}

/**
 * R5: A module-scope const whose name ends in _STYLE or Style and whose type /
 * inferred shape looks like a StyleObject (plain object literal) in a widget
 * .tsx file. Warning only.
 */
function checkR5(sf, findings, filePath) {
  if (!isWidgetFile(filePath)) return;
  function walk(node) {
    // Look for top-level variable declarations (depth: VariableStatement →
    // VariableDeclarationList → VariableDeclaration).
    if (
      ts.isVariableStatement(node) &&
      node.parent &&
      ts.isSourceFile(node.parent)
    ) {
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        if (!/_STYLE$/.test(name) && !/Style$/.test(name)) continue;
        // Check that the initializer is an object literal (StyleObject shape).
        if (decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) {
          findings.push({
            rule: "R5",
            severity: "warn",
            file: filePath,
            line: lineOf(sf, decl),
            message: `loose StyleObject const '${name}' at module scope — consider factoring into a recipe()`,
          });
        }
      }
    }
    // Only walk top-level children (VariableStatement lives at source-file level).
    if (!ts.isSourceFile(node)) return;
    ts.forEachChild(node, walk);
  }
  walk(sf);
}

/**
 * R6: Widget constructor called in call-expression form (Box({...})) instead
 * of JSX syntax in a .tsx file. Hard rule.
 */
function checkR6(sf, findings, filePath) {
  if (!filePath.endsWith(".tsx")) return;
  function walk(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      WIDGET_NAMES.has(node.expression.text)
    ) {
      // Ignore calls that are part of a JSX expression (tsx transform emits
      // _jsx(Box, ...) but we parse before transform, so a genuine call-form
      // is spelled Box({...}) directly in source).
      // A safe heuristic: the argument is an object literal (props bag) and
      // the result is not inside another JSX expression's spread/attribute.
      const arg0 = node.arguments[0];
      if (arg0 && ts.isObjectLiteralExpression(arg0)) {
        // Exclude: the call is itself inside a JSX expression (it's a helper,
        // not a call-form component invocation). Check the nearest JSX ancestor.
        let inJsx = false;
        for (let p = node.parent; p; p = p.parent) {
          if (
            ts.isJsxElement(p) ||
            ts.isJsxSelfClosingElement(p) ||
            ts.isJsxExpression(p)
          ) {
            inJsx = true;
            break;
          }
        }
        if (!inJsx) {
          findings.push({
            rule: "R6",
            severity: "error",
            file: filePath,
            line: lineOf(sf, node),
            message: `widget '${node.expression.text}' called as a function — use JSX syntax <${node.expression.text} ... /> instead`,
          });
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
}

// R11: Box→<div>, Text→<span>; lowercased as JSX intrinsics they are not real
// HTML elements, so the jsx-runtime's createElement(tag) yields inline unknown
// elements that collapse min-width/max-height/overflow/border.
const INLINE_PRIMITIVE_TAGS = new Map([
  ["box", "Box"],
  ["text", "Text"],
]);
/**
 * R11: a lowercase <box>/<text> JSX intrinsic tag (the Box/Text primitives
 * mis-spelled). Use the capitalized primitive. Hard rule.
 */
function checkR11(sf, findings, filePath) {
  if (!filePath.endsWith(".tsx")) return;
  function walk(node) {
    const tag =
      ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node) ? node.tagName : null;
    if (tag && ts.isIdentifier(tag) && INLINE_PRIMITIVE_TAGS.has(tag.text)) {
      findings.push({
        rule: "R11",
        severity: "error",
        file: filePath,
        line: lineOf(sf, node),
        message: `lowercase <${tag.text}> becomes an inline unknown element (createElement('${tag.text}')) — use the <${INLINE_PRIMITIVE_TAGS.get(tag.text)}> primitive`,
      });
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
}

/**
 * R7: Post-hoc spec.attrs= mutation. `<any>.attrs = ...` assignment after a
 * spec is built. Hard rule (mirrors the report-only (a) rule in lint-dom-ban,
 * but as a hard error here).
 */
function checkR7(sf, findings, filePath) {
  function walk(node) {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "attrs"
    ) {
      findings.push({
        rule: "R7",
        severity: "error",
        file: filePath,
        line: lineOf(sf, node),
        message: `post-hoc spec mutation '${node.left.getText(sf)} = …' — declare attrs on the spec at construction`,
      });
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
}

/**
 * R10: Comment contains a history/narration marker. Checks all `//` and `/* *\/`
 * comment ranges in the source for the prohibited patterns. Warning only — the
 * heuristic can't catch 100% of subjective cases.
 *
 * Markers:
 *   - "was X" where X is a lowercase letter (before/after narration)
 *   - "(was " (parenthesised was-narration)
 *   - "DEAD CSS"
 *   - "Lessons-from-v1"
 *   - "Phase N" where N is one or more digits (phase-tag reference)
 *   - "the legacy path was removed"
 */
const R10_PATTERNS = [
  { re: /\bwas [a-z]/, label: '"was X" narration' },
  { re: /\(was /, label: '"(was ..." narration' },
  { re: /DEAD CSS/, label: '"DEAD CSS" marker' },
  { re: /Lessons-from-v1/, label: '"Lessons-from-v1" marker' },
  { re: /Phase \d/, label: '"Phase N" task tag' },
  { re: /the legacy path was removed/, label: '"the legacy path was removed" narration' },
];

function checkR10(sf, code, findings, filePath) {
  // Collect all comment ranges using the TS scanner's comment-range utility.
  // forEachComment walks every node's leading + trailing trivia; we deduplicate
  // by tracking seen [pos, end] pairs since many nodes share trivia.
  const seen = new Set();
  ts.forEachLeadingCommentRange(code, 0, (pos, end, kind) => {
    const key = `${pos}:${end}`;
    if (seen.has(key)) return;
    seen.add(key);
    const text = code.slice(pos, end);
    // Strip comment delimiters so we only match against the comment body.
    const body = kind === ts.SyntaxKind.SingleLineCommentTrivia
      ? text.slice(2) // strip leading `//`
      : text.slice(2, -2); // strip `/*` … `*/`
    for (const { re, label } of R10_PATTERNS) {
      if (re.test(body)) {
        // Compute line number from position.
        const line = (code.slice(0, pos).match(/\n/g) ?? []).length + 1;
        findings.push({
          rule: "R10",
          severity: "warn",
          file: filePath,
          line,
          message: `comment contains history/narration marker (${label}) — rewrite to present-tense current behavior`,
        });
        break; // one finding per comment block, first matching pattern wins
      }
    }
  });

  // Also scan inner positions (non-leading trivia) by walking every token.
  function walkTokens(node) {
    const fullStart = node.getFullStart();
    const start = node.getStart(sf);
    // Leading trivia of this token (from fullStart to start)
    const process = (pos, end, kind) => {
      const key = `${pos}:${end}`;
      if (seen.has(key)) return;
      seen.add(key);
      const text = code.slice(pos, end);
      const body = kind === ts.SyntaxKind.SingleLineCommentTrivia
        ? text.slice(2)
        : text.slice(2, -2);
      for (const { re, label } of R10_PATTERNS) {
        if (re.test(body)) {
          const line = (code.slice(0, pos).match(/\n/g) ?? []).length + 1;
          findings.push({
            rule: "R10",
            severity: "warn",
            file: filePath,
            line,
            message: `comment contains history/narration marker (${label}) — rewrite to present-tense current behavior`,
          });
          break;
        }
      }
    };
    ts.forEachLeadingCommentRange(code, fullStart, process);
    ts.forEachTrailingCommentRange(code, node.getEnd(), process);
    ts.forEachChild(node, walkTokens);
  }
  walkTokens(sf);
}

// ── Per-file entry point ──────────────────────────────────────────────────────

export function lintConventions(code, filePath) {
  if (!isConventionScope(filePath)) return [];
  const findings = [];
  const sf = parse(code, filePath);
  const parseDiags = sf.parseDiagnostics;
  if (parseDiags && parseDiags.length > 0) {
    return [{
      rule: "parse",
      severity: "error",
      file: filePath,
      line: 1,
      message: `failed to parse (${parseDiags.length} syntax error(s)) — conventions could not be verified`,
    }];
  }
  checkR1(sf, findings, filePath);
  checkR3(sf, findings, filePath);
  checkR5(sf, findings, filePath);
  checkR6(sf, findings, filePath);
  checkR7(sf, findings, filePath);
  checkR11(sf, findings, filePath);
  checkR10(sf, code, findings, filePath);
  return findings;
}

// ── File collection ───────────────────────────────────────────────────────────

function collect(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collect(p, out);
    else if ((p.endsWith(".ts") || p.endsWith(".tsx")) && !p.endsWith(".d.ts")) out.push(p);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

function main() {
  const root = process.cwd();
  const args = process.argv.slice(2);

  let files;
  if (args.length > 0) {
    // Explicit file list: lint only those files (relative or absolute).
    files = args
      .map((a) => (a.startsWith("/") ? a : join(root, a)))
      .filter((f) => existsSync(f) && !f.endsWith(".d.ts"));
  } else {
    // Full tree scan.
    files = [];
    for (const d of [
      "js/apps",
      "js/chrome",
      "js/ui",
      "js/runtime",
    ]) {
      collect(join(root, d), files);
    }
  }

  let errors = 0;
  let warnings = 0;
  const RULES = ["R1", "R3", "R5", "R6", "R7", "R10", "R11"];
  const counts = Object.fromEntries(RULES.map((r) => [r, 0]));

  for (const file of files) {
    const rel = relative(root, file);
    const code = readFileSync(file, "utf8");
    for (const f of lintConventions(code, rel)) {
      counts[f.rule] = (counts[f.rule] ?? 0) + 1;
      if (f.severity === "warn") {
        warnings++;
        console.warn(`WARN  [${f.rule}] ${f.file}:${f.line}  ${f.message}`);
      } else {
        errors++;
        console.error(`ERROR [${f.rule}] ${f.file}:${f.line}  ${f.message}`);
      }
    }
  }

  console.log(`\nlint-conventions summary:`);
  const WARN_RULES = new Set(["R5", "R10"]);
  for (const r of RULES) {
    const sev = WARN_RULES.has(r) ? "warn" : "error";
    console.log(`  ${r} (${sev}): ${counts[r] ?? 0}`);
  }
  console.log(`  errors: ${errors}, warnings: ${warnings}`);

  if (errors > 0) {
    console.error(`\nlint-conventions: ${errors} error(s)`);
    process.exit(1);
  }
  console.log(`\nlint-conventions: ${warnings > 0 ? `${warnings} warning(s), ` : ""}clean`);
}

if (import.meta.main) main();
