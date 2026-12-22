import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepIn } from "./daemon.ts";

test("a file handed back is kept beside one of the same name, never over it", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-kept-"));
  try {
    const at = join(folder, "Downloads");
    expect(keepIn(at, ".env", new Uint8Array([49]))).toBe(join(at, ".env"));
    const second = keepIn(at, ".env", new Uint8Array([50]));
    expect(second).toBe(join(at, ".env 2"));
    expect(readFileSync(join(at, ".env"), "utf8")).toBe("1");
    expect(readFileSync(second, "utf8")).toBe("2");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
