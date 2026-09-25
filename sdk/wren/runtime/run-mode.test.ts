// The run's mode decides whether its VM carries a debugger. A made app (F10)
// must never get one: without a debug engine no interpret can install the
// line hook, which costs loop- and call-heavy code 60-95%.
import { describe, expect, test } from "bun:test";
import { runDebugs } from "./runtime.ts";

describe("runDebugs", () => {
  test("the IDE debugs its runs", () => {
    expect(runDebugs("ide")).toBe(true);
  });
  test("a made app never does", () => {
    expect(runDebugs("app")).toBe(false);
  });
});
