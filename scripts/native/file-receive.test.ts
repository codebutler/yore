import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Not an OS drag: stand-in receivers play the drag server. The real AppKit
// boundary is external-file-promise-gpu.test.ts (an unlocked console).
test.skipIf(process.platform !== "darwin")(
  "promise drops: one owned root, exact bytes and order, explicit failures, SDL keeps path drags, detach ignores late writes",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yore-file-receive-"));
    try {
      for (const command of [
        [
          "xcrun",
          "clang++",
          "-std=c++20",
          "-fobjc-arc",
          join(import.meta.dir, "file-receive.test.mm"),
          "-framework",
          "AppKit",
          "-o",
          join(root, "receive"),
        ],
        [join(root, "receive")],
      ]) {
        const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
        const [code, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ code, error: code ? error : "" }).toEqual({ code: 0, error: "" });
        if (command[0] !== "xcrun") expect(output).toContain("FILE_RECEIVE_CLOSED");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
