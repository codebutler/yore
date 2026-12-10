import { expect, test } from "bun:test";
import { resolve } from "node:path";

test.skipIf(process.platform !== "darwin" || !process.env.YORE_SKIA_FFI_LIBRARY)(
  "AppKit promise snapshots preserve bytes, empty files, one-shot ownership and write failures",
  async () => {
    const manifest = resolve(import.meta.dir, "../../sdk/platform/native/yore-native/Cargo.toml");
    const child = Bun.spawn(
      [
        "cargo",
        "test",
        "--locked",
        "--manifest-path",
        manifest,
        "--no-default-features",
        "--features",
        "macos",
        "--test",
        "macos_appkit",
        "--",
        "file_promise",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [code, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, error: code ? error : "" }).toEqual({ code: 0, error: "" });
    expect(output).toContain("FILE_PROMISE_CLOSED");
  },
  60_000,
);
