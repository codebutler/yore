import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentCommand, complaint, request } from "./wine.ts";

test("what Wine says is told only as far as it helps", () => {
  const log = [
    "0024:err:module:import_dll Library MSVCP60.dll (which is needed by L\"C:\\\\a.exe\") not found",
    "0024:err:module:import_dll Library MSVCP60.dll (which is needed by L\"C:\\\\b.dll\") not found",
  ].join("\n");
  expect(complaint(log)).toBe("It needs MSVCP60.dll, which it did not bring along.");
  expect(complaint("wine: failed to open 'x.exe'")).toBe("failed to open 'x.exe'");
  expect(complaint("00d0:err:winediag:nodrv_CreateWindow no driver")).toBeNull();
});

test.if(Bun.which("bash") !== null && process.platform === "linux")(
  "a second program starts beside the first, and the first one's code is the answer",
  async () => {
    const top = mkdtempSync(join(tmpdir(), "yore-agent-"));
    try {
      const [pipe, said] = [join(top, "more"), join(top, "said")];
      // A Wine that writes down what it is asked, and a server that is done
      // once two programs were.
      const program = (name: string, body: string) => {
        writeFileSync(join(top, name), `#!/bin/bash\n${body}\n`);
        chmodSync(join(top, name), 0o755);
      };
      program("wine", `echo "$PWD|$*" >>"${said}"; [ "$1" != first ] || exit 7`);
      program("wineserver", `until [ "$(wc -l <"${said}")" -ge 3 ]; do sleep 0.05; done`);
      Bun.spawnSync(["mkfifo", pipe]);
      const [command = "", ...args] = agentCommand(pipe, "C:\\a.reg", {
        folder: top,
        words: ["first", "a b"],
      });
      const child = spawn(command, args, {
        env: { PATH: `${top}:${process.env["PATH"] ?? ""}` },
      });
      const code = new Promise((resolve) => child.once("exit", resolve));
      writeFileSync(pipe, request({ folder: "/", words: ["second", "it's", "ü"] }));
      expect(await code).toBe(7);
      expect(readFileSync(said, "utf8").trim().split("\n").sort()).toEqual(
        [`${process.cwd()}|regedit /S C:\\a.reg`, `${top}|first a b`, "/|second it's ü"].sort(),
      );
    } finally {
      rmSync(top, { recursive: true });
    }
  },
);
