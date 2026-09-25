// sdk/lib/sh/internal/expand.js — the POSIX word-expansion pipeline (§10.2 of
// docs/terminal.md), evaluating the tree-sitter CST's expansion nodes against
// the shell's env + the async VFS. Pure logic with injected async hooks
// (`runSubst` for `$(…)`, `listDir` for globbing) so it's fully `bun
// test`-able with fakes — no kernel, no real VFS, no DOM.
//
// The pipeline, per POSIX order, for each argument word:
//   1. tilde     — leading unquoted `~` / `~/…` → $HOME
//   2. parameter — $VAR, ${VAR}, ${VAR:-default}/:=/:?/:+, ${#VAR}, and the
//                  specials $? $# $@ $* $$ $! $0 $1..  (operators beyond these
//                  + brace + arithmetic are deferred, §10.9)
//   3. command   — $(…) / `…` via the injected runSubst (trailing \n trimmed)
//   4. field-split — UNQUOTED expansion results split on $IFS; literal/quoted
//                    text never splits (the parser already did source-level
//                    word splitting)
//   5. pathname  — *, ?, [..] against the VFS via listDir; quoted/escaped
//                  metacharacters are literal (nullglob off → no match keeps
//                  the pattern). THIS is why we use tree-sitter: `'*'`
//                  (raw_string) and `\*` never glob, bare `*` (word) does.
//   6. quote removal — quotes are structure in the CST, so this falls out.
//
// The whole word is modelled as a list of *segments*, each carrying a per-char
// glob mask (is this char a live wildcard?) and a `splittable` flag (did it
// come from an unquoted expansion?). That char-level mask is what makes quoted
// and backslash-escaped metacharacters correctly inert.

const DEFAULT_IFS = " \t\n";
const GLOB_META = "*?[";

/** A length-n boolean array (the per-char glob mask). */
const mask = (n: number, val: boolean) => Array.from({ length: n }, () => val);

// A tree-sitter CST node, as used by this module + exec.ts. Loosely typed —
// see sdk/lib/sh/internal/parser.ts (no vendored .d.ts for web-tree-sitter).
export type CstNode = {
  type: string;
  isNamed?: boolean;
  namedChildren: CstNode[];
  children: CstNode[];
  childCount: number;
  text: string;
  child: (i: number) => CstNode;
  childForFieldName: (field: string) => CstNode | null;
  childrenForFieldName?: (field: string) => CstNode[];
  fieldNameForChild?: (i: number) => string | null;
};

export type Segment = { text: string; splittable: boolean; glob: boolean[] };

export type ExpandCtx = {
  status?: number;
  positional?: string[];
  ifs?: string;
  pid?: number;
  lastBgPid?: number;
  name0?: string;
  getVar?: (name: string) => string | undefined;
  setVar?: (name: string, value: string) => void;
  home?: (user?: string) => string | undefined;
  runSubst: (node: CstNode) => Promise<string>;
  cwd: string;
  listDir: (path: string) => Promise<string[] | null>;
};

/** Resolve a parameter name (incl. specials) to its string value. */
function paramValue(name: string, ctx: ExpandCtx) {
  switch (name) {
    case "?":
      return String(ctx.status ?? 0);
    case "#":
      return String((ctx.positional ?? []).length);
    case "@":
    case "*":
      return (ctx.positional ?? []).join((ctx.ifs ?? DEFAULT_IFS)[0] ?? " ");
    case "$":
      return String(ctx.pid ?? 0);
    case "!":
      return String(ctx.lastBgPid ?? 0);
    case "0":
      return ctx.name0 ?? "sh";
  }
  if (/^[1-9][0-9]*$/.test(name)) return (ctx.positional ?? [])[Number(name) - 1] ?? "";
  return ctx.getVar?.(name);
}

/** Whether a parameter is "set" (distinguishes unset from set-but-empty). */
function isSpecial(name: string) {
  return /^[?#@*$!0]$/.test(name) || /^[1-9][0-9]*$/.test(name);
}

const literalSeg = (text: string): Segment => ({
  text,
  splittable: false,
  glob: mask(text.length, false),
});

/** Expand a `word` literal: process backslash escapes (escaped char → literal,
 * not glob-active) + leading unquoted tilde. Unescaped chars stay glob-live. */
function expandWordLiteral(text: string, ctx: ExpandCtx, isFirst: boolean) {
  let s = text;
  let tildeLen = 0;
  if (isFirst && s[0] === "~") {
    const slash = s.indexOf("/");
    const userPart = slash === -1 ? s.slice(1) : s.slice(1, slash);
    const home = ctx.home?.(userPart || undefined);
    if (home != null) {
      const rest = slash === -1 ? "" : s.slice(slash);
      s = home + rest;
      tildeLen = home.length; // the home prefix is literal, not glob-active
    }
  }
  const out = [];
  const glob = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) {
      out.push(s[i + 1]);
      glob.push(false); // escaped → literal
      i++;
    } else {
      out.push(s[i]);
      glob.push(true);
    }
  }
  // The substituted home prefix must not be glob-active either.
  for (let i = 0; i < tildeLen && i < glob.length; i++) glob[i] = false;
  return { text: out.join(""), splittable: false, glob };
}

/** Apply a ${VAR:op word} parameter-expansion operator. */
async function applyOperator(
  name: string,
  opToken: string,
  operandNode: CstNode | null,
  ctx: ExpandCtx,
) {
  const raw = paramValue(name, ctx);
  const set = isSpecial(name) ? true : raw !== undefined;
  const value = raw ?? "";
  const colon = opToken.startsWith(":");
  const wantAlt = set && (colon ? value !== "" : true); // for :+/+
  const useDefault = !set || (colon && value === "");
  const operand = operandNode ? await expandToString(operandNode, ctx) : "";
  switch (opToken.replace(":", "")) {
    case "-":
      return useDefault ? operand : value;
    case "=":
      if (useDefault) {
        ctx.setVar?.(name, operand);
        return operand;
      }
      return value;
    case "?":
      if (useDefault) throw new Error(`${name}: ${operand || "parameter null or not set"}`);
      return value;
    case "+":
      return wantAlt ? operand : "";
    default:
      return value;
  }
}

/** Expand a `${…}` node to its string value (no splitting). */
async function expandBraceExpansion(node: CstNode, ctx: ExpandCtx) {
  const named = node.namedChildren;
  // ${#VAR} — a '#' immediately after '${' marks string length (distinct from
  // the ${VAR#pat} remove-prefix operator, where '#' follows the name).
  const lengthOp = node.children[1] && !node.children[1].isNamed && node.children[1].type === "#";
  const nameNode = named.find(
    (n: { type: string }) => n.type === "variable_name" || n.type === "special_variable_name",
  );
  const name = nameNode ? nameNode.text : "";
  if (lengthOp) return String((paramValue(name, ctx) ?? "").length);
  // operator token (:- := :? :+ - = ? +) + operand word, if present
  const opTok = node.children.find((c: CstNode) => !c.isNamed && /^:?[-=?+]$/.test(c.type));
  if (opTok) {
    const operand = named.find((n: CstNode) => n !== nameNode); // the operand word, if any
    return applyOperator(name, opTok.type, operand ?? null, ctx);
  }
  return paramValue(name, ctx) ?? "";
}

/** The variable name of a `$NAME` simple expansion (incl. specials). */
function simpleExpansionName(node: CstNode) {
  const n = node.namedChildren.find(
    (c: { type: string }) => c.type === "variable_name" || c.type === "special_variable_name",
  );
  return n ? n.text : "";
}

/** Expand a single CST node to ONE joined string (used for operands + the
 * pieces of a double-quoted string — no field splitting). */
async function expandToString(node: CstNode, ctx: ExpandCtx) {
  const segs = await wordSegments(node, ctx, false);
  return segs.map((s) => s.text).join("");
}

/**
 * Expand one CST argument node to a list of segments (char-level glob mask +
 * splittable flag). `isFirst` enables leading-tilde expansion.
 * @returns {Promise<Segment[]>}
 */
async function wordSegments(node: CstNode, ctx: ExpandCtx, isFirst: boolean): Promise<Segment[]> {
  switch (node.type) {
    case "command_name":
      return wordSegments(node.namedChildren[0] ?? node, ctx, isFirst);

    case "word":
      return [expandWordLiteral(node.text, ctx, isFirst)];

    case "raw_string": {
      // '…' — strip the single quotes; fully literal.
      return [literalSeg(node.text.slice(1, -1))];
    }

    case "simple_expansion": {
      const value = paramValue(simpleExpansionName(node), ctx) ?? "";
      return [{ text: value, splittable: true, glob: mask(value.length, true) }];
    }

    case "expansion": {
      const value = await expandBraceExpansion(node, ctx);
      return [{ text: value, splittable: true, glob: mask(value.length, true) }];
    }

    case "command_substitution": {
      const out = (await ctx.runSubst(node)).replace(/\n+$/, "");
      return [{ text: out, splittable: true, glob: mask(out.length, true) }];
    }

    case "string": {
      // "…" — expand inner parts; everything is quoted (no split, no glob).
      const segs = [];
      for (const child of node.namedChildren) {
        if (child.type === "string_content") {
          segs.push(literalSeg(child.text));
        } else {
          segs.push(literalSeg(await expandToString(child, ctx)));
        }
      }
      return segs.length ? segs : [literalSeg("")];
    }

    case "concatenation": {
      const segs = [];
      const kids = node.namedChildren;
      for (let i = 0; i < kids.length; i++) {
        segs.push(...(await wordSegments(kids[i], ctx, isFirst && i === 0)));
      }
      return segs;
    }

    default:
      // Unknown node — fall back to its literal text, unquoted.
      return [expandWordLiteral(node.text, ctx, isFirst)];
  }
}

/** Field-split a segment list on IFS. Only `splittable` (unquoted-expansion)
 * segments split; literal/quoted text concatenates. Returns fields carrying a
 * per-char glob-active mask. */
type Field = { value: string; active: boolean[]; touched: boolean };

function splitFields(segments: Segment[], ifs: string) {
  const fields: Field[] = [];
  let cur: Field | null = null;
  const ensure = (): Field => (cur ??= { value: "", active: [], touched: false });
  const push = (ch: string, glob: boolean) => {
    const f = ensure();
    f.value += ch;
    f.active.push(glob);
    f.touched = true;
  };
  const breakField = () => {
    if (cur) fields.push(cur);
    cur = null;
  };

  for (const seg of segments) {
    if (!seg.splittable) {
      // Literal/quoted: a quoted empty string still creates a field.
      ensure().touched = true;
      for (let i = 0; i < seg.text.length; i++) push(seg.text[i], seg.glob[i]);
      continue;
    }
    // Unquoted expansion result: split on IFS runs.
    let inField = false;
    for (let i = 0; i < seg.text.length; i++) {
      const ch = seg.text[i];
      if (ifs.includes(ch)) {
        if (inField || cur) breakField();
        inField = false;
      } else {
        push(ch, seg.glob[i]);
        inField = true;
      }
    }
  }
  breakField();
  // Drop fields that are empty AND came purely from (split) expansion — a
  // quoted "" was marked touched and is kept.
  return fields.filter((f) => f.value.length > 0 || f.touched);
}

// ── Globbing ────────────────────────────────────────────────────────────────

/** Build a RegExp matching ONE path segment from a value + glob-active mask.
 * Active *,?,[…] become wildcards; everything else (incl. inactive metachars)
 * is literal. */
function segmentMatcher(value: string, active: boolean[]) {
  let re = "^";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (active[i] && ch === "*") re += "[^/]*";
    else if (active[i] && ch === "?") re += "[^/]";
    else if (active[i] && ch === "[") {
      const close = value.indexOf("]", i + 1);
      if (close === -1) {
        re += "\\[";
      } else {
        let body = value.slice(i + 1, close);
        body = body.replace(/^[!^]/, "^").replace(/\\/g, "\\\\");
        re += "[" + body + "]";
        i = close;
      }
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(re + "$");
}

const hasActiveMeta = (field: Field) =>
  [...field.value].some((ch, i) => field.active[i] && GLOB_META.includes(ch));

const dequote = (field: Field) => field.value;

/** Pathname-expand one field against the VFS. No match → the literal word
 * (nullglob off). Multi-segment patterns walk directories level by level. */
async function globField(field: Field, ctx: ExpandCtx) {
  if (!hasActiveMeta(field)) return [dequote(field)];

  // Split value + mask into path segments on '/'.
  const segs = [];
  let v = "";
  let a = [];
  for (let i = 0; i < field.value.length; i++) {
    if (field.value[i] === "/") {
      segs.push({ v, a });
      v = "";
      a = [];
    } else {
      v += field.value[i];
      a.push(field.active[i]);
    }
  }
  segs.push({ v, a });

  const absolute = field.value.startsWith("/");
  if (absolute) segs.shift(); // leading "" from the root slash

  let cands: { parts: string[]; dir: string }[] = [{ parts: [], dir: absolute ? "/" : ctx.cwd }];
  for (const seg of segs) {
    const globby = [...seg.v].some((ch, i) => seg.a[i] && GLOB_META.includes(ch));
    const next: { parts: string[]; dir: string }[] = [];
    if (!globby) {
      for (const c of cands) {
        next.push({ parts: [...c.parts, seg.v], dir: joinPath(c.dir, seg.v) });
      }
    } else {
      const matcher = segmentMatcher(seg.v, seg.a);
      // A leading dot in a name matches only a literal '.' in the pattern
      // ('.' is never a wildcard, so its presence at index 0 is what counts).
      const allowDot = seg.v[0] === ".";
      for (const c of cands) {
        const names = (await ctx.listDir(c.dir)) ?? [];
        for (const name of names.slice().sort()) {
          if (!allowDot && name.startsWith(".")) continue;
          if (matcher.test(name))
            next.push({ parts: [...c.parts, name], dir: joinPath(c.dir, name) });
        }
      }
    }
    cands = next;
    if (cands.length === 0) break;
  }
  if (cands.length === 0) return [dequote(field)]; // nullglob off
  const prefix = absolute ? "/" : "";
  return cands.map((c) => prefix + c.parts.join("/")).sort();
}

function joinPath(dir: string, name: string) {
  if (dir === "/") return "/" + name;
  return dir.replace(/\/$/, "") + "/" + name;
}

/**
 * Expand one argument CST node to its final list of fields (after tilde,
 * parameter, command-sub, splitting, and globbing).
 * @returns {Promise<string[]>}
 */
export async function expandWord(node: CstNode, ctx: ExpandCtx): Promise<string[]> {
  const segments = await wordSegments(node, ctx, true);
  const fields = splitFields(segments, ctx.ifs ?? DEFAULT_IFS);
  const out = [];
  for (const f of fields) out.push(...(await globField(f, ctx)));
  return out;
}

/**
 * Expand a list of argument CST nodes to a flat argv (after all expansions).
 * @param {object[]} nodes
 * @param {object} ctx
 * @returns {Promise<string[]>}
 */
export async function expandArgs(nodes: CstNode[], ctx: ExpandCtx): Promise<string[]> {
  const argv = [];
  for (const n of nodes) argv.push(...(await expandWord(n, ctx)));
  return argv;
}
