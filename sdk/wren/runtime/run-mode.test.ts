// The run's mode decides whether its VM carries a debugger. A made app (F10)
// must never get one: without a debug engine no interpret can install the
// line hook, which costs loop- and call-heavy code 60-95%.
import { describe, expect, test } from "bun:test";
import { reportEventSampleError, runDebugs } from "./runtime.ts";

describe("runDebugs", () => {
  test("the IDE debugs its runs", () => {
    expect(runDebugs("ide")).toBe(true);
  });
  test("a made app never does", () => {
    expect(runDebugs("app")).toBe(false);
  });
});

test("a malformed form event sample names the form in Output", () => {
  const output: { kind: string; text: string }[] = [];
  reportEventSampleError(
    (entry) => output.push(entry),
    7,
    { object: "", event: "Click" },
    "Window1",
    new Error('Form.Click: arg "e" expected value, got object'),
  );
  expect(output).toEqual([
    {
      kind: "error",
      text: 'Event sample error in Window1.Click: Form.Click: arg "e" expected value, got object',
    },
  ]);
});
