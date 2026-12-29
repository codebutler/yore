import { expect, test } from "bun:test";
import { asHostname } from "./computer-name.ts";

test("a name becomes one a host may have", () => {
  expect(asHostname("Zoë’s Computer!")).toBe("zoe-s-computer");
  expect(asHostname("  a..b- ")).toBe("a.b");
  expect(asHostname("---")).toBe("");
  expect(asHostname("x".repeat(80))).toHaveLength(63);
});
