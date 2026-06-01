import { test, expect } from "bun:test";
import { styled } from "./styled.ts";
import { Box } from "./primitives.ts";

// NOTE: the Phase-0 inert-spec model carries children on `props.children` (the
// automatic JSX runtime), and style at `spec.style` — NOT a `.props.style`
// wrapper or positional rest-arg children. These assertions follow the FIXED
// Phase-0 ground truth (the plan's illustrative snippets predate that fix).

test("styled merges a static style object into the base widget", () => {
  const Panel = styled(Box, { padding: "8px", background: "red" });
  const tree = Panel({ children: "hi" });
  expect(tree.style).toMatchObject({ padding: "8px", background: "red" });
  expect(tree.children).toBe("hi");
});

test("styled accepts a function of props", () => {
  const Btn = styled(Box, (p: { active?: boolean }) => ({ opacity: p.active ? 1 : 0.5 }));
  expect(Btn({ active: true }).style).toMatchObject({ opacity: 1 });
  expect(Btn({ active: false }).style).toMatchObject({ opacity: 0.5 });
});

test("call-site style wins over styled defaults", () => {
  const Panel = styled(Box, { padding: "8px" });
  expect(Panel({ style: { padding: "2px" } }).style!.padding).toBe("2px");
});

test("non-style props and children forward to the base", () => {
  const Panel = styled(Box, { padding: "8px" });
  const onClick = () => {};
  const tree = Panel({ onClick, class: "x", children: ["a", "b"] });
  expect(tree.class).toBe("x");
  expect(tree.on!.click).toBe(onClick);
  expect(tree.children).toEqual(["a", "b"]);
});

test("styling a styled widget composes (later defaults override earlier)", () => {
  const A = styled(Box, { padding: "8px", color: "red" });
  const B = styled(A, { color: "blue" });
  expect(B({}).style).toMatchObject({ padding: "8px", color: "blue" });
});
