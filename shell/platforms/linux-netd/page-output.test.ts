import { expect, test } from "bun:test";
import type { Response } from "../../../sdk/wren/worker-protocol.ts";
import { outputLimit } from "./page-output.ts";

const text = "x".repeat(40);
const over = (...messages: Response[]) => {
  const said = outputLimit(100);
  return () => {
    for (const message of messages) said(message);
  };
};

test("what a page prints and what it keeps count together", () => {
  const print: Response = { type: "write", text };
  const keep: Response = { type: "post", name: "storeValue", arg: text };
  expect(over(print, keep)).not.toThrow();
  expect(over(print, keep, print)).toThrow("It writes too much");
  expect(over(keep, keep)).toThrow("It writes too much");
  expect(over({ type: "post", name: "storeValue", arg: [text, 1, null, text, text] })).toThrow();
});

test("many messages of nothing count too, and questions do not", () => {
  const nothing: Response = { type: "write", text: "" };
  expect(over(...Array.from({ length: 101 }, () => nothing))).toThrow("It writes too much");
  // The script waits for each of them.
  const asks: Response = { type: "call", id: 1, name: "markdown", arg: "x".repeat(200) };
  expect(over(asks)).not.toThrow();
});
