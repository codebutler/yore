import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseIso } from "../sdk/system/files/internal/iso9660.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  candidatePointer,
  preparePromotion,
  GECKO_BASE,
  sha256,
  verifyPointer,
  verifyProvenance,
} from "./gecko-release.mjs";

/** @type {string[]} */
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});
const commit = "a".repeat(40);
function candidate(compressed = false, glue = "export class Gecko {}") {
  const dist = mkdtempSync(join(tmpdir(), "gecko-release-"));
  directories.push(dist);
  const contents = {
    "gecko.js": glue,
    [compressed ? "gecko.wasm.zst" : "gecko.wasm"]: "wasm fixture",
  };
  const provenance = {
    schema: 1,
    wrapper: { repository: "https://github.com/codebutler/firefox-wasm", commit },
    engine: { commit: "b".repeat(40) },
    files: Object.fromEntries(
      Object.entries(contents).map(([name, value]) => [
        name,
        { bytes: Buffer.byteLength(value), sha256: sha256(value) },
      ]),
    ),
  };
  for (const [name, value] of Object.entries(contents)) writeFileSync(join(dist, name), value);
  writeFileSync(join(dist, "gecko-provenance.json"), JSON.stringify(provenance));
  return { dist, provenance };
}

test("candidate records the verified source and uses the image hash as its version", () => {
  const { dist, provenance } = candidate();
  expect(verifyProvenance(dist, commit)).toEqual(provenance);
  const bytes = Buffer.from("disc fixture");
  const pointer = candidatePointer(bytes, provenance);
  expect(pointer.version).toBe(sha256(bytes));
  expect(() => {
    verifyPointer(pointer, bytes);
  }).not.toThrow();
});

test("a changed artifact or wrong requested source cannot be packaged", () => {
  const { dist } = candidate();
  expect(() => verifyProvenance(dist, "c".repeat(40))).toThrow("provenance");
  writeFileSync(join(dist, "gecko.wasm"), "tampered wasm");
  expect(() => verifyProvenance(dist, commit)).toThrow("integrity");
});

test("module candidates verify both engine and pthread artifacts and inspect external glue", () => {
  const { dist, provenance } = candidate();
  /** @param {string} name @param {string} source */
  const record = (name, source) => {
    writeFileSync(join(dist, name), source);
    provenance.files[name] = { bytes: Buffer.byteLength(source), sha256: sha256(source) };
    writeFileSync(join(dist, "gecko-provenance.json"), JSON.stringify(provenance));
  };
  record("gecko-engine.mjs", "export default function createGecko() {}");
  expect(() => verifyProvenance(dist, commit)).toThrow("pthread entrypoint");
  record("gecko-pthread.mjs", "import createGecko from './gecko-engine.mjs'; createGecko();");
  expect(verifyProvenance(dist, commit)).toEqual(provenance);
  record("gecko-engine.mjs", "missing function: _anotherNewStub");
  expect(() => verifyProvenance(dist, commit)).toThrow("_anotherNewStub");
});

test("verified candidate rejects every new glue import stub", () => {
  const { dist } = candidate(
    false,
    "missing function: _Unwind_GetIP; missing function: _ZN7mozilla2gl2js13HostNestDepthEv; missing function: _anotherNewStub",
  );
  expect(() => verifyProvenance(dist, commit)).toThrow(
    "Gecko glue has new missing function stubs:\n_ZN7mozilla2gl2js13HostNestDepthEv\n_anotherNewStub",
  );
});

test("an unrecorded compressed file cannot silently override the verified raw engine", () => {
  const { dist } = candidate();
  writeFileSync(join(dist, "gecko.wasm.zst"), "unverified compressed engine");
  expect(() => verifyProvenance(dist, commit)).toThrow("unrecorded");
});

test("promotion rejects altered bytes and foreign origins", () => {
  const image = Buffer.from("disc");
  const pointer = candidatePointer(image, {});
  expect(() => {
    verifyPointer(pointer, Buffer.from("other disc"));
  }).toThrow("integrity");
  pointer.image.url = "https://example.com/disc.iso";
  expect(() => {
    verifyPointer(pointer, image);
  }).toThrow("integrity");
});

test("rollback supports numeric historical disc versions", () => {
  const image = Buffer.from("historical disc");
  const pointer = {
    version: 8,
    image: { url: `${GECKO_BASE}/8.iso`, bytes: image.length, sha256: sha256(image) },
  };
  expect(() => {
    verifyPointer(pointer, image);
  }).not.toThrow();
});

function promotion() {
  const previous = candidatePointer(Buffer.from("old disc"), {});
  const next = candidatePointer(Buffer.from("new disc"), {});
  const request = {
    action: "promote",
    imageSha256: next.image.sha256,
    expectedCurrentSha256: previous.image.sha256,
    verificationUrl: "https://github.com/codebutler/yore/pull/123",
  };
  return { previous, next, request };
}

test("promotion rejects a stale channel or the wrong candidate before writing", () => {
  const { next, previous, request } = promotion();
  expect(() =>
    preparePromotion(next, previous, { ...request, expectedCurrentSha256: "0".repeat(64) }),
  ).toThrow("Channel changed");
  expect(() =>
    preparePromotion(next, previous, { ...request, imageSha256: "0".repeat(64) }),
  ).toThrow("Wrong candidate");
});

test("channel preparation requires a recognized action and a downstream validation reference", () => {
  const { next, previous, request } = promotion();
  expect(() => preparePromotion(next, previous, { ...request, action: "invalid" })).toThrow(
    "Invalid channel action",
  );
  expect(() =>
    preparePromotion(next, previous, { ...request, verificationUrl: "https://example.com/report" }),
  ).toThrow("validation report");
  expect(() =>
    preparePromotion(
      { ...next, image: { ...next.image, url: "https://example.com/disc.iso" } },
      previous,
      request,
    ),
  ).toThrow("integrity");
});

test("promotion and rollback retain exact image identity without mutating saved pointers", () => {
  const { next, previous, request } = promotion();
  const promoted = preparePromotion(next, previous, request);
  expect(promoted.image).toEqual(next.image);
  expect(next.validation).toBeUndefined();
  const rolledBack = preparePromotion(previous, promoted, {
    ...request,
    action: "rollback",
    imageSha256: previous.image.sha256,
    expectedCurrentSha256: promoted.image.sha256,
  });
  expect(rolledBack.image).toEqual(previous.image);
  expect(rolledBack.validation.action).toBe("rollback");
  expect(previous.validation).toBeUndefined();
});

test.each([false, true])(
  "the ISO packager preserves engine and provenance (compressed=%s)",
  async (compressed) => {
    const { dist, provenance } = candidate(compressed);
    expect(verifyProvenance(dist, commit)).toEqual(provenance);
    const wasm = compressed ? "gecko.wasm.zst" : "gecko.wasm";
    const isoPath = join(dist, "candidate.iso");
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./build-gecko-iso-package.mjs", import.meta.url)), dist, isoPath],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(result.stderr || result.stdout);
    const image = readFileSync(isoPath);
    const iso = await parseIso(image);
    const read = (name) => {
      const entry = iso.root.children.find((node) => node.name === name);
      expect(entry).toBeDefined();
      return image.subarray(entry.lba * 2048, entry.lba * 2048 + entry.size);
    };
    expect(JSON.parse(read("gecko-provenance.json").toString())).toEqual(provenance);
    expect(JSON.parse(read("disc.json").toString())).toEqual({
      wasm,
      compressed,
    });
    expect(sha256(read(wasm))).toBe(provenance.files[wasm].sha256);
    expect(sha256(read("gecko.js"))).toBe(provenance.files["gecko.js"].sha256);
    expect(() => {
      verifyPointer(candidatePointer(image, provenance), image);
    }).not.toThrow();
  },
);
