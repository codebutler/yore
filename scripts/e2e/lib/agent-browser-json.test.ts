import { expect, test } from "bun:test";
import { createJsonEvaluator } from "./agent-browser-json.ts";

test("evaluation keeps the existing command and same-function JSON payload", () => {
  const calls: (readonly string[])[] = [];
  const evaluate = createJsonEvaluator((args) => {
    calls.push(args);
    return JSON.stringify({ success: true, data: { result: { text: "ready", count: 3 } } });
  });
  const fn = (count: number) => ({ text: "ready", count });
  expect(evaluate(fn, 3)).toEqual({ text: "ready", count: 3 });
  expect(calls).toEqual([["eval", `(${fn.toString()})(...[3])`]]);
});

test("void evaluations preserve missing result as undefined", () => {
  const evaluate = createJsonEvaluator(() => '{"success":true,"data":{}}');
  // Observe the runtime value independently of its statically undefined type.
  const actual: unknown = Reflect.apply(evaluate, undefined, [() => {}]);
  expect(actual).toBeUndefined();
});

test("malformed envelopes and reported failures fail closed", () => {
  for (const raw of [
    "",
    "{}",
    '{"success":"true"}',
    '{"success":true}',
    '{"success":false,"error":4}',
  ]) {
    expect(() => createJsonEvaluator(() => raw)(() => null)).toThrow();
  }
  expect(() =>
    createJsonEvaluator(() => '{"success":false,"error":"remote failed"}')(() => null),
  ).toThrow("remote failed");
});

test("non-finite numbers and cycles are rejected before invoking the transport", () => {
  let invoked = false;
  const evaluate = createJsonEvaluator(() => {
    invoked = true;
    return '{"success":true,"data":{}}';
  });
  expect(() => evaluate((value: number) => value, NaN)).toThrow("JSON values");
  expect(() => evaluate((value: number) => value, Infinity)).toThrow("JSON values");
  const cyclic: { next?: typeof cyclic } = {};
  cyclic.next = cyclic;
  expect(() => evaluate((value: typeof cyclic) => value, cyclic)).toThrow("cycle");
  expect(invoked).toBe(false);
});

test("non-finite remote numbers remain their JSON null result", () => {
  const evaluate = createJsonEvaluator(() => '{"success":true,"data":{"result":null}}');
  const result = evaluate(() => NaN);
  expect(result).toBeNull();
});
