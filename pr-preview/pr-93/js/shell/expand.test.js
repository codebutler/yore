// @ts-nocheck
import { test, expect, describe, beforeAll } from "bun:test";
import { initParser, parseScript } from "./parser.js";
import { expandWord, expandArgs } from "./expand.js";

beforeAll(async () => {
  await initParser();
});

/** A fake expansion context: env vars, positionals, a glob dir-lister, and a
 * command-substitution stub keyed by the node's source text. */
function makeCtx(over = {}) {
  const vars = over.vars ?? {};
  const dirs = over.dirs ?? {};
  const subst = over.subst ?? {};
  return {
    cwd: over.cwd ?? "/Home",
    ifs: " \t\n",
    status: over.status ?? 0,
    positional: over.positional ?? [],
    getVar: (n) => vars[n],
    setVar: (n, v) => (vars[n] = v),
    home: (u) => (u ? (over.userHomes?.[u] ?? null) : (over.home ?? "/Home/eric")),
    runSubst: async (node) => subst[node.text] ?? "",
    listDir: async (p) => dirs[p] ?? null,
    _vars: vars,
  };
}

/** Parse `echo …`, expand its argument words, return the resulting argv. */
async function expand(src, ctx) {
  const tree = parseScript(src);
  try {
    const cmd = tree.rootNode.descendantsOfType("command")[0];
    return await expandArgs(cmd.namedChildren.slice(1), ctx);
  } finally {
    tree.delete();
  }
}

describe("literals & quote removal", () => {
  test("plain words pass through", async () => {
    expect(await expand("echo hello world", makeCtx())).toEqual(["hello", "world"]);
  });
  test("single quotes are literal (one field, quotes removed)", async () => {
    expect(await expand("echo 'a b' c", makeCtx())).toEqual(["a b", "c"]);
  });
  test("double quotes group + strip", async () => {
    expect(await expand('echo "a b"', makeCtx())).toEqual(["a b"]);
  });
  test("empty double-quote is a real (empty) field", async () => {
    expect(await expand('echo "" x', makeCtx())).toEqual(["", "x"]);
  });
});

describe("parameter expansion", () => {
  const ctx = () => makeCtx({ vars: { X: "hi", E: "" } });
  test("$VAR and ${VAR}", async () => {
    expect(await expand("echo $X ${X}", ctx())).toEqual(["hi", "hi"]);
  });
  test("unset bare var expands to nothing (field dropped)", async () => {
    expect(await expand("echo a $NOPE b", ctx())).toEqual(["a", "b"]);
  });
  test("quoted unset var is an empty field", async () => {
    expect(await expand('echo "$NOPE" end', ctx())).toEqual(["", "end"]);
  });
  test("${VAR:-default} uses default only when unset/empty", async () => {
    expect(await expand("echo ${NOPE:-fallback}", ctx())).toEqual(["fallback"]);
    expect(await expand("echo ${E:-fallback}", ctx())).toEqual(["fallback"]);
    expect(await expand("echo ${X:-fallback}", ctx())).toEqual(["hi"]);
  });
  test("${VAR:=default} assigns into the env", async () => {
    const c = ctx();
    expect(await expand("echo ${NEW:=assigned}", c)).toEqual(["assigned"]);
    expect(c._vars.NEW).toBe("assigned");
  });
  test("${VAR:+alt} yields alt only when set+non-empty", async () => {
    expect(await expand("echo ${X:+yes}", ctx())).toEqual(["yes"]);
    expect(await expand("echo ${E:+yes}", ctx())).toEqual([]); // empty → ""→dropped
  });
  test("${#VAR} is the string length", async () => {
    expect(await expand("echo ${#X}", ctx())).toEqual(["2"]);
  });
});

describe("special parameters", () => {
  test("$? $# $0 and positionals", async () => {
    const ctx = makeCtx({ status: 7, positional: ["one", "two", "three"] });
    expect(await expand("echo $?", ctx)).toEqual(["7"]);
    expect(await expand("echo $#", ctx)).toEqual(["3"]);
    expect(await expand("echo $1 $3", ctx)).toEqual(["one", "three"]);
    expect(await expand("echo $@", ctx)).toEqual(["one", "two", "three"]);
  });
});

describe("word splitting on IFS", () => {
  const ctx = () => makeCtx({ vars: { LIST: "a b   c" } });
  test("unquoted expansion splits on whitespace runs", async () => {
    expect(await expand("echo $LIST", ctx())).toEqual(["a", "b", "c"]);
  });
  test("quoted expansion does NOT split", async () => {
    expect(await expand('echo "$LIST"', ctx())).toEqual(["a b   c"]);
  });
  test("a literal space (quoted) is not a split point", async () => {
    expect(await expand("echo 'a b'", ctx())).toEqual(["a b"]);
  });
});

describe("command substitution", () => {
  test("$(…) output, trailing newlines trimmed", async () => {
    const ctx = makeCtx({ subst: { "$(date)": "Mon Jun 9\n\n" } });
    expect(await expand("echo $(date)", ctx)).toEqual(["Mon", "Jun", "9"]); // unquoted → split
  });
  test("quoted $(…) is one field", async () => {
    const ctx = makeCtx({ subst: { "$(date)": "Mon Jun 9\n" } });
    expect(await expand('echo "$(date)"', ctx)).toEqual(["Mon Jun 9"]);
  });
  test("backticks work too", async () => {
    const ctx = makeCtx({ subst: { "`echo hi`": "hi\n" } });
    expect(await expand("echo `echo hi`", ctx)).toEqual(["hi"]);
  });
});

describe("concatenation", () => {
  test("literal + expansion glue into one word", async () => {
    expect(await expand("echo pre$X", makeCtx({ vars: { X: "fix" } }))).toEqual(["prefix"]);
  });
  test("adjacent quoted + unquoted", async () => {
    expect(await expand('echo a"b"c', makeCtx())).toEqual(["abc"]);
  });
});

describe("tilde", () => {
  test("~ and ~/path expand to home (unquoted, leading only)", async () => {
    const ctx = makeCtx({ home: "/Home/eric" });
    expect(await expand("echo ~", ctx)).toEqual(["/Home/eric"]);
    expect(await expand("echo ~/docs", ctx)).toEqual(["/Home/eric/docs"]);
  });
  test("~ inside quotes or mid-word is literal", async () => {
    const ctx = makeCtx({ home: "/Home/eric" });
    expect(await expand('echo "~"', ctx)).toEqual(["~"]);
    expect(await expand("echo a~", ctx)).toEqual(["a~"]);
  });
});

describe("pathname expansion (globbing)", () => {
  const dirs = {
    "/Home": ["a.txt", "b.txt", "c.md", ".hidden"],
    "/Home/sub": ["x.txt", "y.log"],
  };
  const ctx = () => makeCtx({ cwd: "/Home", dirs });

  test("* expands to sorted matches, skipping dotfiles", async () => {
    expect(await expand("echo *.txt", ctx())).toEqual(["a.txt", "b.txt"]);
  });
  test("? matches a single char", async () => {
    expect(await expand("echo ?.md", ctx())).toEqual(["c.md"]);
  });
  test("a quoted glob is LITERAL — the whole reason we use tree-sitter", async () => {
    expect(await expand("echo '*.txt'", ctx())).toEqual(["*.txt"]);
    expect(await expand('echo "*.txt"', ctx())).toEqual(["*.txt"]);
  });
  test("a backslash-escaped metacharacter is literal", async () => {
    expect(await expand("echo \\*.txt", ctx())).toEqual(["*.txt"]);
  });
  test("no match → the literal pattern (nullglob off)", async () => {
    expect(await expand("echo *.zzz", ctx())).toEqual(["*.zzz"]);
  });
  test("leading-dot pattern matches dotfiles", async () => {
    expect(await expand("echo .*", ctx())).toEqual([".hidden"]);
  });
  test("multi-segment glob walks directories", async () => {
    expect(await expand("echo sub/*.txt", ctx())).toEqual(["sub/x.txt"]);
  });
  test("absolute glob keeps its leading slash", async () => {
    expect(await expand("echo /Home/*.md", ctx())).toEqual(["/Home/c.md"]);
  });
});

describe("expandWord (single node)", () => {
  test("expands one argument node to its fields", async () => {
    const tree = parseScript("echo $LIST");
    try {
      const arg = tree.rootNode.descendantsOfType("command")[0].namedChildren[1];
      expect(await expandWord(arg, makeCtx({ vars: { LIST: "p q" } }))).toEqual(["p", "q"]);
    } finally {
      tree.delete();
    }
  });
});
