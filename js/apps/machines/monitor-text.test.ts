import { describe, expect, test } from "bun:test";
import { createMonitorParser } from "./monitor-text.ts";

describe("createMonitorParser", () => {
  test("splits complete lines and keeps the unterminated tail as partial", () => {
    const p = createMonitorParser();
    expect(p.push("QEMU 8.2.0 monitor\r\n(qemu) ")).toEqual({
      lines: ["QEMU 8.2.0 monitor"],
      partial: "(qemu) ",
    });
  });

  test("accumulates a partial line across pushes", () => {
    const p = createMonitorParser();
    expect(p.push("(qe")).toEqual({ lines: [], partial: "(qe" });
    expect(p.push("mu) ")).toEqual({ lines: [], partial: "(qemu) " });
  });

  test("strips ANSI CSI sequences and BEL", () => {
    const p = createMonitorParser();
    const r = p.push("\x1b[K(qemu) info\x07 status\x1b[0m\r\n");
    expect(r.lines).toEqual(["(qemu) info status"]);
    expect(r.partial).toBe("");
  });

  test("handles \\r\\n split across chunk boundaries without losing the line", () => {
    const p = createMonitorParser();
    expect(p.push("VM status: running\r")).toEqual({
      lines: [],
      partial: "VM status: running",
    });
    expect(p.push("\n(qemu) ")).toEqual({
      lines: ["VM status: running"],
      partial: "(qemu) ",
    });
  });

  test("bare \\r redraws the current line from column 0", () => {
    const p = createMonitorParser();
    p.push("(qemu) inf");
    // readline redraw: back to col 0, repaint the fuller line
    expect(p.push("\r(qemu) info status")).toEqual({
      lines: [],
      partial: "(qemu) info status",
    });
  });

  test("strips an escape sequence split across chunk boundaries", () => {
    const p = createMonitorParser();
    expect(p.push("done\x1b[0")).toEqual({ lines: [], partial: "done" });
    expect(p.push("mmore")).toEqual({ lines: [], partial: "donemore" });
  });

  test("a lone trailing ESC is carried, not rendered", () => {
    const p = createMonitorParser();
    expect(p.push("x\x1b")).toEqual({ lines: [], partial: "x" });
    expect(p.push("[2Ky")).toEqual({ lines: [], partial: "xy" });
  });

  test("consecutive newlines produce empty scrollback lines", () => {
    const p = createMonitorParser();
    expect(p.push("a\r\n\r\nb\r\n")).toEqual({ lines: ["a", "", "b"], partial: "" });
  });
});
