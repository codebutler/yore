import { required as requireFixture } from "../std/testing/required.ts";
import { fixturePromise } from "../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import { makeProgram, type ProgramTerminal } from "./program/internal/program.ts";
import { args, readLine, write } from "./terminal.ts";

/** A terminal whose input is `lines`, answered only when `release` is
 *  called, and that counts how many reads overlap. */
function slowTerminal(lines: string[]) {
  const written: string[] = [];
  let open = 0;
  let mostOpen = 0;
  const waiting: (() => void)[] = [];
  const terminal: ProgramTerminal = {
    args: () => ["a", "b"],
    async readLine() {
      open++;
      mostOpen = Math.max(mostOpen, open);
      await new Promise<void>((resolve) => waiting.push(resolve));
      open--;
      return lines.shift() ?? null;
    },
    write: (text) => written.push(text),
  };
  return {
    terminal,
    written,
    mostOpen: () => mostOpen,
    /** Answer the read that waits now. */
    release: async () => {
      while (!waiting.length) await Promise.resolve();
      requireFixture(waiting.shift(), "terminal.test.ts:31: expected waiting.shift()")();
    },
  };
}

const programWith = (terminal?: ProgramTerminal) =>
  makeProgram({ title: "t", path: "", end() {}, ...(terminal ? { terminal } : {}) });

describe("Terminal", () => {
  test("reads that overlap are answered one at a time, in the order asked", async () => {
    const t = slowTerminal(["first", "second", "third"]);
    const program = programWith(t.terminal);
    // Main.run()'s read, then a timer block's read inside its wait.
    const outer = readLine(program);
    const inner = readLine(program);
    const last = readLine(program);
    await t.release();
    await t.release();
    await t.release();
    expect(await Promise.all([outer, inner, last])).toEqual(["first", "second", "third"]);
    expect(t.mostOpen()).toBe(1);
  });

  test("a read that fails does not stop the next one", async () => {
    let calls = 0;
    const program = programWith({
      args: () => [],
      readLine: () => {
        return fixturePromise(() => {
          if (++calls === 1) throw new Error("stdin closed");
          return "next";
        });
      },
      write() {},
    });
    const failed = readLine(program);
    const next = readLine(program);
    {
      expect(failed).rejects.toThrow("stdin closed");
      await Promise.resolve();
    }
    expect(await next).toBe("next");
  });

  test("args and write reach the program's terminal", () => {
    const t = slowTerminal([]);
    const program = programWith(t.terminal);
    expect(args(program)).toEqual(["a", "b"]);
    write(program, "> ");
    expect(t.written).toEqual(["> "]);
  });

  test("a program with no terminal is told so (NO_TERMINAL)", async () => {
    const program = programWith();
    for (const call of [
      () => args(program),
      () => {
        write(program, "x");
      },
    ])
      expect(call).toThrow(expect.objectContaining({ code: "NO_TERMINAL" }));
    {
      expect(readLine(program)).rejects.toMatchObject({ code: "NO_TERMINAL" });
      await Promise.resolve();
    }
  });
});
