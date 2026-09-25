import { describe, expect, test } from "bun:test";
import { createBwStrace, formatStraceRec } from "./bw-strace.ts";

describe("bw-strace", () => {
  test("records ops with relative t and formats strace-like lines", () => {
    const s = createBwStrace();
    s.begin("test");
    s.rec({ side: "worker", op: "yorewm_write", args: "len=40", result: "40", dt: 12.1 });
    s.rec({ side: "wine", op: "yorewm", args: 'CreateWindow hwnd=0x1 "mIRC"' });
    const lines = s.dump().split("\n");
    expect(lines[0]).toContain("yoreBwStrace dump");
    expect(lines.some((l) => l.includes("yorewm_write(len=40) = 40") && l.includes("ms>"))).toBe(
      true,
    );
    expect(lines.some((l) => l.includes("wine") && l.includes("CreateWindow"))).toBe(true);
  });

  test("ring drops oldest past cap", () => {
    const s = createBwStrace();
    s.begin("cap");
    for (let i = 0; i < 8100; i++) {
      s.rec({ side: "main", op: "x", args: `i=${i}`, result: "ok" });
    }
    expect(s.events().length).toBeLessThanOrEqual(8000);
    const dump = s.dump();
    expect(dump).toContain("i=8099");
    expect(dump).not.toContain("args=i=0)");
  });

  test("formatStraceRec pads and includes optional fields", () => {
    const line = formatStraceRec({
      t: 1.5,
      side: "main",
      op: "fetch",
      args: "name=root.zip",
      result: "bytes=100",
      dt: 3,
    });
    expect(line).toContain("fetch(name=root.zip) = bytes=100 <3.0ms>");
  });

  test("preserves a producer timestamp when delivery is delayed", () => {
    const s = createBwStrace();
    s.begin("worker-clock");
    const rec = s.rec({
      t: 1234,
      side: "worker",
      op: "launch_sample",
      args: "jitFresh=10",
    });
    expect(rec.t).toBe(1234);
    expect(s.dump()).toContain("1234.0 worker launch_sample");
  });
});
