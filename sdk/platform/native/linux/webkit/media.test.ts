import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playsMedia } from "./media.ts";

const folder = mkdtempSync(join(tmpdir(), "yore-media-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** A gst-inspect-1.0 that writes down what it is asked and ends with `status`. */
function inspect(status: number): string {
  const path = join(folder, `inspect-${String(status)}`);
  writeFileSync(path, `#!/bin/sh\necho "$@" > "$0.asked"\nexit ${String(status)}\n`);
  chmodSync(path, 0o755);
  return path;
}

test("pages have no players where GStreamer has no way to the speakers", async () => {
  const no = inspect(1);
  expect(await playsMedia(no)).toBe(false);
  expect(readFileSync(`${no}.asked`, "utf8")).toBe("--exists autoaudiosink\n");
  expect(await playsMedia(inspect(0))).toBe(true);
});

test("they keep them when it cannot be asked", async () => {
  expect(await playsMedia(inspect(127))).toBe(true);
  expect(await playsMedia(join(folder, "nobody"))).toBe(true);
});
