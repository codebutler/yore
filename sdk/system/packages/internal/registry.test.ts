import { test, expect } from "bun:test";
import { getPackage, listPackages } from "./registry.ts";

test("getPackage returns the sample entry with all required fields", () => {
  const e = getPackage("sample");
  expect(e.pkgId).toBe("sample");
  for (const k of ["title", "isoName", "url", "bytes", "sha256", "version", "volumeName"]) {
    expect(e[k] !== undefined && e[k] !== null && e[k] !== "").toBe(true);
  }
  expect(e.isoName).toMatch(/\.iso$/);
});

test("getPackage throws on unknown id", () => {
  expect(() => getPackage("nope")).toThrow();
});

test("vmware-tools is a channel ISO package for Machines guest tools", () => {
  const e = getPackage("vmware-tools");
  expect(e.title).toBe("VMware Tools for Windows");
  expect(e.isoName).toBe("vmware-tools.iso");
  expect(e.channel).toBe(true);
  expect(e.url).toBe("https://pc-previews.eric-c6b.workers.dev/packages/vmware-tools/1.iso");
  expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(e.bytes).toBe(0);
});

test("files-kind packages carry a manifest thunk and size, and no iso fields", () => {
  const files = listPackages().filter((p) => p.kind === "files");
  expect(files.length).toBeGreaterThan(0);
  for (const p of files) {
    expect(typeof p.manifest).toBe("function");
    expect(p.bytes).toBeGreaterThan(0);
    expect(p.version).toBeTruthy();
    expect(p.isoName).toBeUndefined();
  }
});

test("butler model manifests match their registry rows", async () => {
  for (const p of listPackages().filter((x) => x.kind === "files")) {
    const m = (await p.manifest()).default;
    expect(m.pkgId).toBe(p.pkgId);
    expect(m.totalBytes).toBe(p.bytes);
    expect(m.files.length).toBeGreaterThan(0);
    for (const f of m.files) {
      expect(f.url).toMatch(/^https:\/\//);
      if (p.keptIn === "folder") {
        // A file in a folder has a plain name, and comes from a pinned commit.
        expect(f.key).toMatch(/^[\w.-]+$/);
        expect(f.scope).toBe("models");
        expect(f.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
      } else {
        expect(f.key).toMatch(/^https:\/\//);
        expect(["webllm/model", "webllm/config", "webllm/wasm"]).toContain(f.scope);
      }
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.bytes).toBeGreaterThan(0);
    }
    expect(m.files.reduce((n: number, f: { bytes: number }) => n + f.bytes, 0)).toBe(m.totalBytes);
  }
});

test("all package ids are unique", () => {
  const ids = listPackages().map((p) => p.pkgId);
  expect(new Set(ids).size).toBe(ids.length);
});
