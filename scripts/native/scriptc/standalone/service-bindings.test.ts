// Which optional bindings a packaged app is given: those whose services its
// own code reaches, through any value import (sdk/gui included), and no
// others.

import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { mainEntrySource } from "./build-app.ts";
import { repository } from "./build.ts";
import { loadBindings, reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";

const FIXTURES = "scripts/native/scriptc/standalone/fixtures";
const named = (rows: readonly { binding: string }[]) =>
  [...new Set(rows.map((row) => row.binding.split("/").at(-1) ?? ""))].sort((a, b) =>
    a.localeCompare(b),
  );

test("Glyphs reaches the clipboard and its links, and not speech or audio", async () => {
  const reached = named(await reachedBindings("apps/glyphs/manifest.ts", SERVICE_BINDINGS));
  // Its Link (sdk/gui) opens through the link opener; nothing in Glyphs
  // imports the opener itself.
  expect(reached).toContain("link-opener.ts");
  expect(reached).toContain("clipboard.ts");
  // Its icon grid takes file drops from Finder.
  expect(reached).toContain("external-files.ts");
  expect(reached).not.toContain("speech.ts");
  expect(reached).not.toContain("audio-media.ts");
});

test("an app that speaks is given speech", async () => {
  const reached = named(await reachedBindings(`${FIXTURES}/speaking-app.ts`, SERVICE_BINDINGS));
  expect(reached).toContain("speech.ts");
});

test("a type-only import needs no binding", async () => {
  const reached = named(await reachedBindings(`${FIXTURES}/typed-speech-app.ts`, SERVICE_BINDINGS));
  expect(reached).not.toContain("speech.ts");
});

test("a prefix row matches any module under it, once per binding", async () => {
  const table = [
    { service: "sdk/system/speech/*", binding: "a.ts" },
    { service: "sdk/system/speech.ts", binding: "a.ts" },
    { service: "sdk/net/*", binding: "b.ts" },
  ];
  expect(await reachedBindings(`${FIXTURES}/speaking-app.ts`, table)).toEqual([
    { service: "sdk/system/speech/*", binding: "a.ts" },
  ]);
});

test("every row names a module that exists and a binding with a default", async () => {
  for (const row of SERVICE_BINDINGS) {
    const service = row.service.endsWith("*") ? row.service.slice(0, -1) : row.service;
    expect(existsSync(join(repository, service))).toBe(true);
  }
  const bindings = await loadBindings(SERVICE_BINDINGS);
  expect(bindings.every((binding) => typeof binding === "function")).toBe(true);
});

test("the emitted main.ts imports just the bindings the app reaches", async () => {
  const services = "shell/platforms/macos-app/services/";
  const imports = (source: string) =>
    [...source.matchAll(new RegExp(`${services}([a-z-]+\\.ts)`, "g"))]
      .map((m) => m[1] ?? "")
      .sort((a, b) => a.localeCompare(b));
  for (const bun of [false, true]) {
    const glyphs = imports(await mainEntrySource("glyphs", { bun, wren: false }));
    expect(glyphs).toContain("clipboard.ts");
    expect(glyphs).toContain("link-opener.ts");
    expect(glyphs).not.toContain("speech.ts");
    expect(imports(await mainEntrySource("text", { bun, wren: false }))).toContain("speech.ts");
  }
  // A Wrench package keeps the full runtime, which binds its own.
  expect(imports(await mainEntrySource("calc", { bun: false, wren: true }))).toEqual([]);
});
