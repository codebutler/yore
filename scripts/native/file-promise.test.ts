import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test.skipIf(process.platform !== "darwin" || !process.env.YORE_SKIA_FFI_LIBRARY)(
  "AppKit promise snapshots preserve bytes, empty files, one-shot ownership and write failures",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yore-file-promise-"));
    try {
      for (const command of [
        [
          "xcrun",
          "clang++",
          "-fobjc-arc",
          join(import.meta.dir, "file-promise.test.mm"),
          "-framework",
          "AppKit",
          "-o",
          join(root, "promise"),
        ],
        [join(root, "promise"), root],
      ]) {
        const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
        const [code, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ code, error: code ? error : "" }).toEqual({ code: 0, error: "" });
        if (command[0] !== "xcrun") expect(output).toContain("FILE_PROMISE_CLOSED");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
