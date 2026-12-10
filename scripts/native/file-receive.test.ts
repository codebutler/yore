import { expect, test } from "bun:test";
import { resolve } from "node:path";

// Not an OS drag: stand-in receivers play the drag server. The real AppKit
// boundary is external-file-promise-gpu.test.ts (an unlocked console).
test.skipIf(process.platform !== "darwin")(
  "file URL and promise drops: private copies, exact bytes and order, explicit failures, detach ignores late writes",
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
        "file_receive",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [code, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, error: code ? error : "" }).toEqual({ code: 0, error: "" });
    expect(output).toContain("FILE_RECEIVE_CLOSED");
  },
  60_000,
);
