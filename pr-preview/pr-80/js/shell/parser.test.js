// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { parseScript, tryParse } from "./parser.js";

const first = (src) => parseScript(src).commands[0];

describe("AST shape — commands & pipelines", () => {
  test("a simple command with args", () => {
    const c = first("ls -la /Home");
    expect(c.type).toBe("Command");
    expect(c.name.text).toBe("ls");
    expect(c.suffix.map((w) => w.text)).toEqual(["-la", "/Home"]);
  });

  test("a pipeline keeps each stage as a Command", () => {
    const p = first("ls | grep foo | wc -l");
    expect(p.type).toBe("Pipeline");
    expect(p.commands.map((c) => c.name.text)).toEqual(["ls", "grep", "wc"]);
  });

  test("an assignment prefix is preserved (not expanded)", () => {
    const c = first("FOO=bar echo hi");
    expect(c.prefix[0]).toEqual({ text: "FOO=bar", type: "AssignmentWord" });
  });
});

describe("AST shape — redirection", () => {
  test("> and 2> parse as Redirect nodes (fd carried in numberIo)", () => {
    const c = first("cmd > out.txt 2> err.txt");
    const redirects = c.suffix.filter((s) => s.type === "Redirect");
    expect(redirects.map((r) => r.op.text)).toEqual([">", ">"]);
    expect(redirects.map((r) => r.file.text)).toEqual(["out.txt", "err.txt"]);
    // the `2` of `2>` rides along as an io-number, not in the op text
    expect(redirects[0].numberIo).toBeUndefined();
    expect(redirects[1].numberIo.text).toBe("2");
  });

  test("append >> and input < parse", () => {
    const append = first("cmd >> log").suffix.find((s) => s.type === "Redirect");
    expect(append.op.text).toBe(">>");
    const input = first("cmd < in.txt").suffix.find((s) => s.type === "Redirect");
    expect(input.op.text).toBe("<");
  });
});

describe("AST shape — sequencing & logic", () => {
  test("&& → LogicalExpression op 'and'", () => {
    const n = first("a && b");
    expect(n.type).toBe("LogicalExpression");
    expect(n.op).toBe("and");
    expect(n.left.name.text).toBe("a");
    expect(n.right.name.text).toBe("b");
  });

  test("|| → LogicalExpression op 'or'", () => {
    expect(first("a || b").op).toBe("or");
  });
});

describe("AST shape — subshells & control flow", () => {
  test("( … ) → Subshell with a CompoundList", () => {
    const n = first("(cd /x; ls)");
    expect(n.type).toBe("Subshell");
    expect(n.list.type).toBe("CompoundList");
    expect(n.list.commands.map((c) => c.name.text)).toEqual(["cd", "ls"]);
  });

  test("for … in → For node", () => {
    expect(first("for x in a b; do echo $x; done").type).toBe("For");
  });

  test("while … → While node", () => {
    expect(first("while true; do echo x; done").type).toBe("While");
  });

  test("if … → If node", () => {
    expect(first("if true; then echo y; fi").type).toBe("If");
  });
});

describe("expansions are MARKED, not performed", () => {
  test("$VAR → a ParameterExpansion node retaining the name", () => {
    const w = first('echo "$HOME"').suffix[0];
    expect(w.expansion[0].type).toBe("ParameterExpansion");
    expect(w.expansion[0].parameter).toBe("HOME");
    // crucially: the literal text is still here for us to resolve later
    expect(w.text).toContain("$HOME");
  });

  test("$(…) → a CommandExpansion carrying a sub-AST", () => {
    const w = first("echo $(date)").suffix[0];
    const exp = w.expansion[0];
    expect(exp.type).toBe("CommandExpansion");
    expect(exp.command).toBe("date");
    expect(exp.commandAST.commands[0].name.text).toBe("date");
  });
});

describe("tryParse — REPL classification", () => {
  test("a complete line is ok", () => {
    const r = tryParse("echo hello");
    expect(r.status).toBe("ok");
    expect(r.ast.commands[0].name.text).toBe("echo");
  });

  test.each([
    ['echo "unterminated', "unclosed double quote"],
    ["echo 'open", "unclosed single quote"],
    ["echo $(ls", "unclosed command substitution"],
    ["for x in a b", "half-finished for"],
    ["if true", "half-finished if"],
    ["ls |", "dangling pipe"],
  ])("incomplete: %s", (src) => {
    expect(tryParse(src).status).toBe("incomplete");
  });

  test.each([
    ["echo ;;", "stray ;;"],
    ["| echo", "leading pipe"],
    ["&& x", "leading &&"],
    ["done", "stray done"],
  ])("genuine syntax error: %s", (src) => {
    expect(tryParse(src).status).toBe("error");
  });
});
