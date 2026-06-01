import { test, expect } from "bun:test";
import { Tooltip } from "./tooltip.tsx";
import { Button } from "./button.tsx";

// Spec-output tests: Tooltip wraps a child and carries the tooltip text on the
// typed host channel (`spec.host.tooltip`) — NEVER a native title="" and NEVER
// the old `data-tooltip` attribute (the global scraper that reads it can't see
// into an app's per-window shadow root, so it was a silent no-op). The DOM impl
// wires it via the system tooltip manager's per-element API; the actual floater
// is a Playwright/system concern.

test("Tooltip wraps the child and carries text on the host channel (no native title, no data-tooltip)", () => {
  const child = Button({ children: "Save" });
  // children arrive via props.children (the automatic JSX runtime).
  const wrapped = Tooltip({ text: "Save the file", children: child });
  expect(wrapped.host!.tooltip!.text).toBe("Save the file");
  // Never a native title, never the shadow-blind data-tooltip attribute.
  expect(wrapped.attrs?.title).toBeUndefined();
  expect(wrapped.attrs?.["data-tooltip"]).toBeUndefined();
  expect(wrapped.children).toBe(child);
});

test("wrapper produces a real layout box (inline-flex) so the per-element tooltip can bind + measure", () => {
  const t = Tooltip({ text: "x", children: "hi" });
  expect(t.tag).toBe("div");
  // NOT display:contents — that generates no box, so pointer listeners and
  // getBoundingClientRect (which the per-element manager needs) wouldn't work.
  expect(t.style).toMatchObject({ display: "inline-flex" });
});

test("placement rides through on the host channel", () => {
  const t = Tooltip({ text: "tip", placement: "bottom" });
  expect(t.host!.tooltip!.placement).toBe("bottom");
});

test("no placement → no placement field", () => {
  const t = Tooltip({ text: "tip" });
  expect(t.host!.tooltip!.placement).toBeUndefined();
});

test("class + extra style merge onto the wrapper", () => {
  const t = Tooltip({ text: "tip", class: "wrap", style: { display: "inline-block" } });
  expect(t.class).toBe("wrap");
  expect(t.style!.display).toBe("inline-block"); // call-site wins
});
