import { test, expect } from "bun:test";
import { Tooltip } from "./tooltip.ts";
import { Button } from "./button.ts";

// Spec-output tests: Tooltip wraps a child and carries the tooltip text in the
// spec output via `data-tooltip` (NEVER a native title=""). The floater appears
// on hover — a Playwright/system concern, noted in blockers (no v2 tooltip
// manager wired yet).

test("Tooltip wraps the child and carries text in spec output (no native title)", () => {
  const child = Button({ children: "Save" });
  // children arrive via props.children (the automatic JSX runtime).
  const wrapped = Tooltip({ text: "Save the file", children: child });
  expect(wrapped.attrs!["data-tooltip"]).toBe("Save the file");
  expect(wrapped.attrs!.title).toBeUndefined(); // never native title
  expect(wrapped.children).toBe(child);
});

test("wrapper is layout-transparent (display:contents) so it doesn't disturb the child", () => {
  const t = Tooltip({ text: "x", children: "hi" });
  expect(t.tag).toBe("div");
  expect(t.style).toMatchObject({ display: "contents" });
});

test("placement rides through as a data attr", () => {
  const t = Tooltip({ text: "tip", placement: "bottom" });
  expect(t.attrs!["data-tooltip-placement"]).toBe("bottom");
});

test("no placement → no placement attr", () => {
  const t = Tooltip({ text: "tip" });
  expect(t.attrs!["data-tooltip-placement"]).toBeUndefined();
});

test("class + extra style merge onto the wrapper", () => {
  const t = Tooltip({ text: "tip", class: "wrap", style: { display: "inline-block" } });
  expect(t.class).toBe("wrap");
  expect(t.style!.display).toBe("inline-block"); // call-site wins
});
