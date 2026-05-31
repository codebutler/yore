// @ts-nocheck
// styled() — composition helper tests. Uses a stub Base widget that
// just records the prop bag it received, so we can assert on the
// merge shape without rendering anything (the actual reactive effect
// wrapping happens inside h() in pc-ui-dom, not here).

import { test, expect } from "bun:test";
import { styled } from "./styled.js";

/** Records the last call's (props, children) for assertions. */
const stubBase = () => {
  let lastProps = undefined;
  let lastChildren = undefined;
  const Base = (props, ...children) => {
    lastProps = props;
    lastChildren = children;
    return { _kind: "stub", props, children };
  };
  return { Base, last: () => ({ props: lastProps, children: lastChildren }) };
};

test("no caller style → baseStyle becomes style verbatim", () => {
  const { Base, last } = stubBase();
  const Tile = styled(Base, { padding: 8, color: "red" });
  Tile();
  expect(last().props.style).toEqual({ padding: 8, color: "red" });
});

test("caller's static style shallow-merges over baseStyle (caller wins)", () => {
  const { Base, last } = stubBase();
  const Tile = styled(Base, { padding: 8, color: "red" });
  Tile({ style: { color: "blue", border: "1px solid" } });
  // padding from base, color overridden by caller, border added.
  expect(last().props.style).toEqual({ padding: 8, color: "blue", border: "1px solid" });
});

test("nested branches (&:hover) survive the merge", () => {
  const { Base, last } = stubBase();
  const Tile = styled(Base, {
    padding: 8,
    "&:hover": { background: "rgb(0 0 0 / 0.1)" },
  });
  Tile({ style: { color: "blue" } });
  expect(last().props.style["&:hover"]).toEqual({ background: "rgb(0 0 0 / 0.1)" });
  expect(last().props.style.color).toBe("blue");
});

test("caller's reactive style → returned style is a function that merges base + caller", () => {
  const { Base, last } = stubBase();
  const Tile = styled(Base, { padding: 8, color: "red" });
  let signal = 0;
  Tile({ style: () => ({ padding: signal }) });
  // Style is a thunk — call it twice to confirm signal updates flow.
  const thunk = last().props.style;
  expect(typeof thunk).toBe("function");
  signal = 4;
  expect(thunk()).toEqual({ padding: 4, color: "red" }); // base color + new padding
  signal = 12;
  expect(thunk()).toEqual({ padding: 12, color: "red" });
});

test("sibling passthrough props (ref, onClick, hidden, aria-*) forward unchanged", () => {
  const { Base, last } = stubBase();
  const Tile = styled(Base, { padding: 8 });
  const ref = () => {};
  const onClick = () => {};
  Tile({ ref, onClick, hidden: true, "aria-label": "Hi", "data-x": "y" });
  expect(last().props.ref).toBe(ref);
  expect(last().props.onClick).toBe(onClick);
  expect(last().props.hidden).toBe(true);
  expect(last().props["aria-label"]).toBe("Hi");
  expect(last().props["data-x"]).toBe("y");
});

test("variadic children pass through to Base", () => {
  const { Base, last } = stubBase();
  const Tile = styled(Base, { padding: 8 });
  const a = { id: "a" };
  const b = { id: "b" };
  Tile({ style: { color: "red" } }, a, b);
  expect(last().children).toEqual([a, b]);
});

test("base style is not mutated across calls", () => {
  const { Base } = stubBase();
  const base = { padding: 8, color: "red" };
  const Tile = styled(Base, base);
  Tile({ style: { color: "blue" } });
  Tile({ style: { color: "green" } });
  expect(base).toEqual({ padding: 8, color: "red" });
});

test("styled() can wrap another styled() — chained composition merges in order", () => {
  const { Base, last } = stubBase();
  const First = styled(Base, { padding: 8, color: "red" });
  const Second = styled(First, { color: "purple", border: "1px solid" });
  Second();
  // Second's base wins over First's base; First's base picked up by
  // Second through the caller-style channel (the merge inside Second
  // becomes the caller-style going into First).
  expect(last().props.style).toEqual({
    padding: 8, // from First's base, untouched
    color: "purple", // Second's base wins over First's
    border: "1px solid", // from Second's base
  });
});

test("reactive caller style on a chained styled() still tracks", () => {
  const { Base, last } = stubBase();
  const First = styled(Base, { padding: 8 });
  const Second = styled(First, { color: "purple" });
  let n = 0;
  Second({ style: () => ({ padding: n }) });
  const thunk = last().props.style;
  expect(typeof thunk).toBe("function");
  n = 16;
  // Second's reactive override flows through First's static base.
  expect(thunk()).toEqual({ padding: 16, color: "purple" });
});
