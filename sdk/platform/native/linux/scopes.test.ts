import { expect, test } from "bun:test";
import { scopeArguments, scopeName } from "./scopes.ts";

test("a scope's name escapes what systemd reads as a separator", () => {
  expect(scopeName("my-app", "1234")).toBe("app-yore-my\\x2dapp-1234.scope");
});

test("a scope can hold what it runs to so much memory", () => {
  const args = scopeArguments("a.scope", "A", ["/bin/true", "-x"], 257, ["MemoryMax=5"]);
  expect(args).toContain("--expand-environment=no");
  expect(args).toContain("--property=MemoryMax=5");
  expect(args.slice(args.indexOf("--"))).toEqual(["--", "/bin/true", "-x"]);
  expect(scopeArguments("a.scope", "A", [], 252)).not.toContain("--expand-environment=no");
});
