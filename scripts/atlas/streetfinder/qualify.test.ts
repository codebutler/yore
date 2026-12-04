import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIso } from "../../lib/iso-builder.ts";
import { verifiedDisc } from "./qualify.ts";

test("qualification requires the image fingerprint and the complete inventory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qualification-"));
  try {
    const path = join(dir, "sample.iso");
    const image = buildIso({ files: { "/DATA/A.TXT": "hello" } });
    writeFileSync(path, image);
    const sha = createHash("sha256").update(image).digest("hex");
    const manifest = `sample.iso  ${String(image.length)} bytes  SHA-256 ${sha}\n1 regular files (bytes, path)\n5 /DATA/A.TXT`;
    expect((await verifiedDisc(path, manifest)).files.size).toBe(1);
    await assert.rejects(
      verifiedDisc(path, manifest.replace(sha, "0".repeat(64))),
      /SHA-256 mismatch/,
    );
    await assert.rejects(
      verifiedDisc(path, manifest.replace("5 /DATA", "4 /DATA")),
      /inventory mismatch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
