// Candidate provenance and channel validation. No credentials or network writes.
import { z } from "zod";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findNewMissingFunctionStubs } from "./gecko-stubs.mjs";

export const GECKO_BASE = "https://pc-previews.eric-c6b.workers.dev/packages/gecko";
/** @param {string | NodeJS.ArrayBufferView} bytes */
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const commitPattern = /^[a-f0-9]{40}$/;
const hashPattern = /^[a-f0-9]{64}$/;

const provenanceSchema = z.looseObject({
  schema: z.number(),
  wrapper: z.looseObject({ repository: z.string(), commit: z.string() }),
  engine: z.looseObject({ commit: z.string() }),
  files: z.record(z.string(), z.looseObject({ bytes: z.number(), sha256: z.string() })),
});
/** @param {string} dist @param {string} expectedCommit */
export function verifyProvenance(dist, expectedCommit) {
  if (!commitPattern.test(expectedCommit)) throw new Error("Expected a full wrapper commit SHA");
  const parsed = provenanceSchema.safeParse(
    JSON.parse(readFileSync(join(dist, "gecko-provenance.json"), "utf8")),
  );
  if (!parsed.success)
    throw new Error("Candidate source provenance does not match the requested commit");
  const provenance = parsed.data;
  if (
    provenance.schema !== 1 ||
    provenance.wrapper.repository !== "https://github.com/codebutler/firefox-wasm" ||
    provenance.wrapper.commit !== expectedCommit ||
    !commitPattern.test(provenance.engine.commit)
  ) {
    throw new Error("Candidate source provenance does not match the requested commit");
  }
  const names = Object.keys(provenance.files);
  const artifactPattern =
    /^(gecko\.js|gecko-(?:engine|pthread)\.mjs|gecko\.wasm(?:\.zst)?|gecko-assets\.json)$/;
  const actualNames = readdirSync(dist).filter((name) => artifactPattern.test(name));
  if (actualNames.sort().join("\n") !== [...names].sort().join("\n")) {
    throw new Error("Candidate contains missing or unrecorded engine files");
  }
  if (!names.includes("gecko.js") || !names.some((name) => /^gecko\.wasm(?:\.zst)?$/.test(name))) {
    throw new Error("Candidate is missing runnable engine files");
  }
  const moduleEngine = names.includes("gecko-engine.mjs");
  if (moduleEngine !== names.includes("gecko-pthread.mjs"))
    throw new Error("Candidate is missing an engine module or its pthread entrypoint");
  for (const [name, identity] of Object.entries(provenance.files)) {
    if (!artifactPattern.test(name)) {
      throw new Error(`Unexpected candidate file: ${name}`);
    }
    const bytes = readFileSync(join(dist, name));
    if (identity.bytes !== bytes.length || identity.sha256 !== sha256(bytes)) {
      throw new Error(`Candidate file failed integrity verification: ${name}`);
    }
  }
  const baseline = readFileSync(
    fileURLToPath(new URL("./gecko-stubs-baseline.txt", import.meta.url)),
    "utf8",
  )
    .split(/\r?\n/)
    .filter(Boolean);
  const newStubs = findNewMissingFunctionStubs(
    readFileSync(join(dist, moduleEngine ? "gecko-engine.mjs" : "gecko.js"), "utf8"),
    baseline,
  );
  if (newStubs.length) {
    throw new Error(`Gecko glue has new missing function stubs:\n${newStubs.join("\n")}`);
  }
  return provenance;
}

/** @template T @param {Uint8Array} image @param {T} provenance */
export function candidatePointer(image, provenance) {
  const version = sha256(image);
  return {
    version,
    image: { url: `${GECKO_BASE}/${version}.iso`, bytes: image.length, sha256: version },
    provenance,
  };
}

const pointerSchema = z.looseObject({
  version: z.unknown(),
  image: z.looseObject({ url: z.string(), bytes: z.number(), sha256: z.string() }),
});
/** @param {unknown} pointer @returns {asserts pointer is z.infer<typeof pointerSchema>} */
function verifyPointerMetadata(pointer) {
  // Numeric historical versions remain valid rollback targets.
  const header = z.looseObject({ version: z.unknown() }).safeParse(pointer);
  const version = String(header.success ? header.data.version : undefined);
  if (!/^[0-9]+$/.test(version) && !hashPattern.test(version))
    throw new Error("Invalid Gecko version");
  const parsed = pointerSchema.safeParse(pointer);
  if (!parsed.success) throw new Error("Gecko channel image failed integrity verification");
  const image = parsed.data.image;
  if (
    image.url !== `${GECKO_BASE}/${version}.iso` ||
    !Number.isSafeInteger(image.bytes) ||
    image.bytes <= 0 ||
    !hashPattern.test(image.sha256)
  )
    throw new Error("Gecko channel image failed integrity verification");
  if (hashPattern.test(version) && version !== image.sha256)
    throw new Error("Content-addressed version does not match image");
}

/** @param {unknown} pointer @param {Uint8Array} image */
export function verifyPointer(pointer, image) {
  verifyPointerMetadata(pointer);
  if (pointer.image.bytes !== image.length || pointer.image.sha256 !== sha256(image))
    throw new Error("Gecko channel image failed integrity verification");
}

/** @param {unknown} next @param {unknown} previous @param {unknown} input */
export function preparePromotion(next, previous, input) {
  verifyPointerMetadata(next);
  verifyPointerMetadata(previous);
  const request = z.record(z.string(), z.unknown()).parse(input);
  if (request.action !== "promote" && request.action !== "rollback")
    throw new Error("Invalid channel action");
  if (previous.image.sha256 !== request.expectedCurrentSha256)
    throw new Error("Channel changed; review current version before promoting");
  if (next.image.sha256 !== request.imageSha256) throw new Error("Wrong candidate digest");
  if (
    typeof request.verificationUrl !== "string" ||
    !/^https:\/\/github\.com\/codebutler\/(yore|pc|firefox-wasm)\//.test(request.verificationUrl)
  )
    throw new Error("Expected a validation report in a codebutler repository");
  return { ...next, validation: { url: request.verificationUrl, action: request.action } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "verify-dist") {
    verifyProvenance(args[0], args[1]);
  } else if (command === "candidate") {
    const [dist, commit, iso, output] = args;
    const provenance = verifyProvenance(dist, commit);
    writeFileSync(
      output,
      JSON.stringify(candidatePointer(readFileSync(iso), provenance), null, 2) + "\n",
    );
  } else if (command === "verify-image") {
    verifyPointer(JSON.parse(readFileSync(args[0], "utf8")), readFileSync(args[1]));
  } else {
    throw new Error(
      "Usage: gecko-release.mjs verify-dist DIST COMMIT | candidate DIST COMMIT ISO OUT | verify-image POINTER ISO",
    );
  }
}
