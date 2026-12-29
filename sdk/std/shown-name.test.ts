import { expect, test } from "bun:test";
import { quotedName, shownName } from "./shown-name.ts";

test("a name is one line, without anything unseen, and not too long", () => {
  expect(shownName("Zoë O’Brien 山田 🎈")).toBe("Zoë O’Brien 山田 🎈");
  expect(shownName("Bob\n\nThis computer\u2028 is\tverified")).toBe(
    "Bob This computer is verified",
  );
  expect(shownName("\u202ebo\u200bB\u2066 \u061c")).toBe("boB");
  expect(shownName("a".repeat(65))).toBe(`${"a".repeat(64)}…`);
  expect(Array.from(shownName("🎈".repeat(500), 10))).toHaveLength(11);
  for (const nothing of [null, undefined, "", " \n\u200e\u3164"])
    expect(shownName(nothing)).toBe("");
});

test("a quoted name cannot end its quotation", () => {
  expect(quotedName("Bob” and “Ann\n»")).toBe("“Bob and Ann”");
  expect(quotedName("a".repeat(9), 4)).toBe("“aaaa…”");
  expect(quotedName("“”")).toBe("");
});
