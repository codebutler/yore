// verifiedYogaBuild against a fixture checkout: a library whose build record
// matches passes, and each way of going stale names what differs.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YOGA_COMPILE_FLAGS, YOGA_SOURCE_SHA256 } from "./build-dylib.mjs";
import { verifiedYogaBuild } from "./verify-build.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "yoga-verify-"));
  const checkout = join(root, "checkout");
  mkdirSync(join(checkout, "vendor/yoga"), { recursive: true });
  mkdirSync(join(checkout, "scripts/native/scriptc/yoga"), { recursive: true });
  writeFileSync(
    join(checkout, "vendor/yoga/manifest.json"),
    JSON.stringify({ revision: "rev", sha256: { "current-grid.patch": "patch" } }),
  );
  const bridge = join(checkout, "scripts/native/scriptc/yoga/bridge.cpp");
  writeFileSync(bridge, "bridge v1");
  const build = join(root, "build");
  mkdirSync(build);
  const library = join(build, "libyore-yoga.dylib");
  writeFileSync(library, "library bytes");
  const record = {
    revision: "rev",
    archiveSha256: YOGA_SOURCE_SHA256,
    patchSha256: "patch",
    bridgeSha256: sha("bridge v1"),
    compiler: "Apple clang",
    flags: [...YOGA_COMPILE_FLAGS],
    library: { path: "libyore-yoga.dylib", sha256: sha("library bytes") },
  };
  const writeRecord = (changes: object = {}) => {
    writeFileSync(join(build, "manifest.json"), JSON.stringify({ ...record, ...changes }));
  };
  writeRecord();
  return { root, checkout, bridge, library, writeRecord };
}

/** What verifiedYogaBuild refuses `f`'s library with, or null. */
async function failure(f: ReturnType<typeof fixture>): Promise<string | null> {
  try {
    await verifiedYogaBuild(f.library, f.checkout);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("a Yoga library built from the checkout's sources is accepted, a stale one named", async () => {
  const f = fixture();
  try {
    expect((await verifiedYogaBuild(f.library, f.checkout)).revision).toBe("rev");
    // The bridge changed since the build (a new entry point, the ABI stamp).
    writeFileSync(f.bridge, "bridge v2");
    expect(await failure(f)).toContain("Stale Yoga bridge");
    writeFileSync(f.bridge, "bridge v1");
    f.writeRecord({ revision: "other" });
    expect(await failure(f)).toContain("Yoga revision differs");
    f.writeRecord({ patchSha256: "other" });
    expect(await failure(f)).toContain("grid patch differs");
    f.writeRecord({ archiveSha256: "other" });
    expect(await failure(f)).toContain("source archive differs");
    f.writeRecord({ flags: ["-O0"] });
    expect(await failure(f)).toContain("other compile flags");
    f.writeRecord();
    writeFileSync(f.library, "replaced");
    expect(await failure(f)).toContain("changed since its build");
    rmSync(join(f.root, "build/manifest.json"));
    expect(await failure(f)).toContain("has no Yoga build record");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
