// @ts-nocheck
import { test, expect, describe, beforeAll } from "bun:test";
import { initParser, parseScript, tryParse } from "./parser.js";

beforeAll(async () => {
  await initParser();
});

/** Parse, hand the rootNode to fn, always free the wasm-backed tree. */
function withRoot(src, fn) {
  const tree = parseScript(src);
  try {
    return fn(tree.rootNode);
  } finally {
    tree.delete();
  }
}
const firstCommand = (root) => root.descendantsOfType("command")[0];
const args = (cmd) => cmd.namedChildren.slice(1); // [command_name, ...arguments]
const opToken = (node) => node.children.find((c) => !c.isNamed)?.type;

describe("CST shape — commands & pipelines", () => {
  test("a command exposes name + arguments", () => {
    withRoot("ls -la /Home", (root) => {
      const c = firstCommand(root);
      expect(c.childForFieldName("name").text).toBe("ls");
      expect(args(c).map((a) => a.text)).toEqual(["-la", "/Home"]);
    });
  });

  test("a pipeline keeps each stage as a command", () => {
    withRoot("ls | grep foo | wc -l", (root) => {
      const pl = root.descendantsOfType("pipeline")[0];
      const cmds = pl.namedChildren.filter((n) => n.type === "command");
      expect(cmds.map((c) => c.childForFieldName("name").text)).toEqual(["ls", "grep", "wc"]);
    });
  });
});

describe("CST shape — redirection", () => {
  test("> 2> >> < parse as file_redirects with operator + destination", () => {
    withRoot("cmd > out 2> err >> log < in", (root) => {
      const frs = root.descendantsOfType("file_redirect");
      expect(frs.map(opToken)).toEqual([">", ">", ">>", "<"]);
      expect(frs.map((fr) => fr.childForFieldName("destination").text)).toEqual([
        "out",
        "err",
        "log",
        "in",
      ]);
      // the `2` of `2>` rides along as a file_descriptor, not in the operator
      expect(frs[0].childForFieldName("descriptor")).toBeNull();
      expect(frs[1].childForFieldName("descriptor").text).toBe("2");
    });
  });
});

describe("CST shape — sequencing, logic, subshell, control flow", () => {
  test("&& / || → a list carrying the operator token", () => {
    withRoot("a && b", (root) => {
      const list = root.descendantsOfType("list")[0];
      expect(list.children.map((c) => c.type)).toEqual(["command", "&&", "command"]);
    });
    withRoot("a || b", (root) => {
      expect(root.descendantsOfType("list")[0].children.map((c) => c.type)).toEqual([
        "command",
        "||",
        "command",
      ]);
    });
  });

  test("( … ) → subshell", () => {
    withRoot("(cd /x; ls)", (root) => {
      const sub = root.descendantsOfType("subshell")[0];
      expect(sub).toBeDefined();
      expect(sub.descendantsOfType("command").map((c) => c.childForFieldName("name").text)).toEqual(
        ["cd", "ls"],
      );
    });
  });

  test("for / while / if → their statement nodes", () => {
    withRoot("for x in a b; do echo $x; done", (root) => {
      expect(root.descendantsOfType("for_statement")[0]).toBeDefined();
    });
    withRoot("while true; do echo x; done", (root) => {
      expect(root.descendantsOfType("while_statement")[0]).toBeDefined();
    });
    withRoot("if true; then echo y; fi", (root) => {
      expect(root.descendantsOfType("if_statement")[0]).toBeDefined();
    });
  });
});

describe("quote fidelity — the reason we use tree-sitter", () => {
  test("'*' is a raw_string (literal) but * / z* are words (globbable)", () => {
    withRoot("echo '*' z*", (root) => {
      const a = args(firstCommand(root));
      expect(a[0].type).toBe("raw_string"); // quoted → literal
      expect(a[1].type).toBe("word"); // unquoted → glob candidate
    });
  });

  test("a quoted glob is DISTINCT from a bare glob (the bash-parser blocker)", () => {
    const quoted = withRoot("echo '*'", (r) => args(firstCommand(r))[0].type);
    const bare = withRoot("echo *", (r) => args(firstCommand(r))[0].type);
    expect(quoted).toBe("raw_string");
    expect(bare).toBe("word");
    expect(quoted).not.toBe(bare);
  });

  test('"$H" is a string wrapping a simple_expansion (quoted, no split)', () => {
    withRoot('echo "q $H"', (root) => {
      const a = args(firstCommand(root))[0];
      expect(a.type).toBe("string");
      expect(
        a.descendantsOfType("simple_expansion")[0].childForFieldName("variable_name")?.text ??
          a.descendantsOfType("variable_name")[0].text,
      ).toBe("H");
    });
  });

  test("bare $H → simple_expansion; ${HOME} → expansion; $(…) → command_substitution", () => {
    withRoot("echo $H ${HOME} $(date)", (root) => {
      const a = args(firstCommand(root));
      expect(a[0].type).toBe("simple_expansion");
      expect(a[1].type).toBe("expansion");
      expect(a[2].type).toBe("command_substitution");
      // command substitution carries its inner command for the executor to run
      expect(a[2].descendantsOfType("command")[0].childForFieldName("name").text).toBe("date");
    });
  });
});

describe("tryParse — REPL classification", () => {
  test("a complete line is ok (and returns a tree to run)", () => {
    const r = tryParse("echo hello");
    expect(r.status).toBe("ok");
    expect(r.tree.rootNode.descendantsOfType("command")[0].childForFieldName("name").text).toBe(
      "echo",
    );
    r.tree.delete();
  });

  test.each([
    ['echo "unterminated', "unterminated double quote"],
    ["echo 'open", "unterminated single quote"],
    ["echo $(ls", "unclosed command substitution"],
    ["for x in a b", "half-finished for"],
    ["if true", "half-finished if"],
    ["ls |", "dangling pipe"],
  ])("incomplete: %s", (src) => {
    expect(tryParse(src).status).toBe("incomplete");
  });

  test("a genuine syntax error (leading pipe) classifies as error", () => {
    expect(tryParse("| echo").status).toBe("error");
  });
});
