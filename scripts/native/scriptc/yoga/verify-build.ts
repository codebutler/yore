// Checks a libyore-yoga.dylib against the checkout before it is bundled: the
// build record build-dylib.mjs wrote beside it (manifest.json) must name the
// Yoga revision, source archive and grid patch vendor/yoga pins, the
// bridge.cpp this checkout has, build-dylib.mjs's compile flags, and the
// library as it is now. A library built from other sources then
// fails the bundle, naming what differs, rather than loading at launch with
// another bridge (bun-engine.ts refuses that too, and lays out with wasm).
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { YOGA_COMPILE_FLAGS, YOGA_SOURCE_SHA256 } from "./build-dylib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");

const buildRecord = z.object({
  revision: z.string(),
  archiveSha256: z.string(),
  patchSha256: z.string(),
  bridgeSha256: z.string(),
  compiler: z.string(),
  flags: z.array(z.string()),
  library: z.object({ path: z.string(), sha256: z.string() }),
});
export type YogaBuildRecord = z.infer<typeof buildRecord>;

const pin = z.object({
  revision: z.string(),
  sha256: z.object({ "current-grid.patch": z.string() }),
});

async function hash(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

/** Throws, naming the stale input and the rebuild route, unless `library`'s
 *  build record matches the checkout (`checkout` is the repository; a test
 *  passes a fixture). */
export async function verifiedYogaBuild(
  library: string,
  checkout = repository,
): Promise<YogaBuildRecord> {
  const rebuild =
    "rebuild with scripts/native/scriptc/yoga/build-dylib.mjs, or leave out --yoga and build-app builds a current one";
  let record: YogaBuildRecord;
  try {
    record = buildRecord.parse(
      JSON.parse(await readFile(join(dirname(library), "manifest.json"), "utf8")),
    );
  } catch (error) {
    throw new Error(`${library} has no Yoga build record (manifest.json): ${rebuild}`, {
      cause: error,
    });
  }
  if ((await hash(library)) !== record.library.sha256)
    throw new Error(`Yoga library changed since its build: ${library}`);
  const vendor = pin.parse(
    JSON.parse(await readFile(join(checkout, "vendor/yoga/manifest.json"), "utf8")),
  );
  if (record.revision !== vendor.revision)
    throw new Error(`Yoga revision differs from the checkout: ${record.revision} (${rebuild})`);
  if (record.archiveSha256 !== YOGA_SOURCE_SHA256)
    throw new Error(`Yoga source archive differs from the pinned one (${rebuild})`);
  if (record.patchSha256 !== vendor.sha256["current-grid.patch"])
    throw new Error(`Yoga grid patch differs from the checkout (${rebuild})`);
  if (
    record.bridgeSha256 !== (await hash(join(checkout, "scripts/native/scriptc/yoga/bridge.cpp")))
  )
    throw new Error(`Stale Yoga bridge: scripts/native/scriptc/yoga/bridge.cpp (${rebuild})`);
  if (record.flags.join(" ") !== YOGA_COMPILE_FLAGS.join(" "))
    throw new Error(
      `Yoga library built with other compile flags: ${record.flags.join(" ")} (${rebuild})`,
    );
  return record;
}
