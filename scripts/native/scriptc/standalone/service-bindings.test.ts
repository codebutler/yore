// Which optional bindings a packaged app is given: those whose services its
// own code reaches, through any value import (sdk/gui included), and no
// others.

import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectImportGraph } from "../../../renderer/import-graph.mjs";
import { mainEntrySource, writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";
import { packagedWorkers } from "./module-workers.ts";
import {
  loadBindings,
  packageRows,
  reachedBindings,
  SERVICE_BINDINGS,
} from "./service-bindings.ts";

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

test("Viewer is given the PDF engine and the workers it runs in, and Glyphs is not", async () => {
  const viewer = named(await reachedBindings("apps/viewer/manifest.ts", SERVICE_BINDINGS));
  expect(viewer).toContain("pdf.ts");
  expect(viewer).toContain("workers.ts");
  expect(named(await reachedBindings("apps/glyphs/manifest.ts", SERVICE_BINDINGS))).not.toContain(
    "pdf.ts",
  );
});

test("an app that exports to PDF is given the exporter", async () => {
  for (const app of ["text", "brush"])
    expect(named(await reachedBindings(`apps/${app}/manifest.ts`, SERVICE_BINDINGS))).toContain(
      "pdf-export.ts",
    );
  expect(named(await reachedBindings("apps/glyphs/manifest.ts", SERVICE_BINDINGS))).not.toContain(
    "pdf-export.ts",
  );
});

test("an app with files keeps their versions, and cuts large ones up in a worker", async () => {
  const text = named(await reachedBindings("apps/text/manifest.ts", SERVICE_BINDINGS));
  expect(text).toContain("file-versions.ts");
  expect(text).toContain("workers.ts");
  // Settings shows and clears the history of all.
  expect(
    named(await reachedBindings("apps/settings-security/manifest.ts", SERVICE_BINDINGS)),
  ).toContain("file-versions.ts");
  // On Linux it lists what the portal remembers too, which no other app needs.
  const linux = packageRows(SERVICE_BINDINGS, { kind: "manifest", bun: true, linux: true });
  expect(named(await reachedBindings("apps/settings-security/manifest.ts", linux))).toContain(
    "portal-permissions.ts",
  );
  expect(named(await reachedBindings("apps/text/manifest.ts", linux))).not.toContain(
    "portal-permissions.ts",
  );
  const scriptc = packageRows(SERVICE_BINDINGS, { kind: "manifest", bun: false });
  expect(named(await reachedBindings("apps/text/manifest.ts", scriptc))).not.toContain(
    "file-versions.ts",
  );
});

test("Filer is given the thumbnail engine and the workers it draws in", async () => {
  const filer = named(await reachedBindings("apps/filer/manifest.ts", SERVICE_BINDINGS));
  expect(filer).toContain("thumbnails.ts");
  expect(filer).toContain("workers.ts");
  // On Linux every dialog's picker shows files' icons too.
  const linux = packageRows(SERVICE_BINDINGS, { kind: "manifest", bun: true, linux: true });
  expect(named(await reachedBindings("apps/text/manifest.ts", linux))).toContain("thumbnails.ts");
});

test("an app that shows films is given what plays them, on Linux", async () => {
  const linux = packageRows(SERVICE_BINDINGS, { kind: "manifest", bun: true, linux: true });
  const chirp = named(await reachedBindings("apps/chirp/manifest.ts", linux));
  for (const binding of ["video.ts", "audio-media.ts", "sound.ts"])
    expect(chirp).toContain(binding);
  const mac = packageRows(SERVICE_BINDINGS, { kind: "manifest", bun: true });
  expect(named(await reachedBindings("apps/chirp/manifest.ts", mac))).not.toContain("video.ts");
});

test("an app that shows a solid is given the worker that draws it", async () => {
  // Viewer shows models itself; a Wrench program reaches MeshView through its adapter.
  const viewer = ["apps/viewer/manifest.ts"];
  const program = ["sdk/wren/generated/gui/mesh/host.ts"];
  const rows = (kind: "manifest" | "wap", linux: boolean, bun = true) =>
    packageRows(SERVICE_BINDINGS, { kind, bun, linux });
  for (const linux of [true, false]) {
    expect(named(await reachedBindings(viewer, rows("manifest", linux)))).toContain("mesh.ts");
    expect(named(await reachedBindings(program, rows("wap", linux)))).toContain("mesh.ts");
  }
  // A ScriptC build has no worker to draw it in.
  const scriptc = rows("manifest", false, false);
  expect(named(await reachedBindings(viewer, scriptc))).not.toContain("mesh.ts");
  const { programs } = packagedWorkers(["shell/platforms/macos-app/services/mesh.ts"]);
  // Beside the renderer's own, which whatever starts a worker carries.
  expect(programs).toContain("sdk/platform/renderer/mesh-worker.ts");
});

test("an app that copies files is given the thread the system copies long ones in, on Linux", async () => {
  const given = async (linux: boolean) =>
    named(
      await reachedBindings(
        "apps/filer/manifest.ts",
        packageRows(SERVICE_BINDINGS, { kind: "manifest", bun: true, linux }),
      ),
    );
  const linux = await given(true);
  for (const binding of ["copy-range.ts", "workers.ts"]) expect(linux).toContain(binding);
  expect(await given(false)).not.toContain("copy-range.ts");
  const { programs } = packagedWorkers(["shell/platforms/linux-app/services/copy-range.ts"]);
  expect(programs).toContain("sdk/platform/native/linux/copy-range-worker.ts");
});

test("an app that speaks is given speech", async () => {
  const reached = named(await reachedBindings(`${FIXTURES}/speaking-app.ts`, SERVICE_BINDINGS));
  expect(reached).toContain("speech.ts");
});

test("an app whose notes sound is given the synthesizer, its SoundFont and the sound it plays in", async () => {
  const rows = await reachedBindings("apps/groove/manifest.ts", SERVICE_BINDINGS);
  for (const binding of ["sound.ts", "audio-tasks.ts", "audio-assets.ts", "midi-synth.ts"])
    expect(named(rows)).toContain(binding);
  expect(rows.flatMap((row) => row.assets?.() ?? [])).toContain("soundfonts/GeneralUser-GS.sf3");
});

test("Mail draws other programs' cards for letters; Calc carries none", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-letter-cards-"));
  try {
    for (const [id, given] of [
      ["mail", true],
      ["calc", false],
    ] as const) {
      const { bindingEntries } = await writeAppPackage(id, join(folder, "package.ts"));
      const reached = named(await reachedBindings(bindingEntries, SERVICE_BINDINGS));
      expect(reached.includes("letter-cards.ts")).toBe(given);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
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

test("only an app that shows web pages brings the web engine, and only on Linux", async () => {
  const engine = async (id: string) =>
    (await reachedBindings(`apps/${id}/manifest.ts`, SERVICE_BINDINGS)).filter((row) =>
      row.binding.endsWith("/web-engine.ts"),
    );
  const text = await engine("text");
  expect(text).not.toHaveLength(0);
  expect(text.every((row) => row.linuxOnly)).toBe(true);
  expect(await engine("glyphs")).toHaveLength(0);
});

test("the emitted main.ts imports just the bindings the app reaches", async () => {
  const services = "shell/platforms/macos-app/services/";
  const imports = (source: string) =>
    [...source.matchAll(new RegExp(`${services}([a-z-]+\\.ts)`, "g"))]
      .map((m) => m[1] ?? "")
      .sort((a, b) => a.localeCompare(b));
  const folder = mkdtempSync(join(tmpdir(), "yore-entry-bindings-"));
  try {
    const written = async (id: string) => {
      mkdirSync(join(folder, id), { recursive: true });
      return writeAppPackage(id, join(folder, id, "package.ts"));
    };
    // Both builds make their main.ts from the one package.
    const packages = {
      glyphs: await written("glyphs"),
      text: await written("text"),
      calc: await written("calc"),
      viewer: await written("viewer"),
    };
    const entry = async (id: keyof typeof packages, bun: boolean) =>
      imports(await mainEntrySource(packages[id], { bun }));
    for (const bun of [false, true]) {
      const glyphs = await entry("glyphs", bun);
      expect(glyphs).toContain("clipboard.ts");
      expect(glyphs).toContain("link-opener.ts");
      expect(glyphs).not.toContain("speech.ts");
      expect(await entry("text", bun)).toContain("speech.ts");
      // A Wrench package's, from the host adapters its program reaches.
      const calc = await entry("calc", bun);
      expect(calc).toContain("link-opener.ts");
      expect(calc).not.toContain("speech.ts");
    }
    // PDFium runs in a module worker: a Bun build's binding, never ScriptC's.
    const viewerBun = await entry("viewer", true);
    expect(viewerBun).toContain("pdf.ts");
    expect(viewerBun).toContain("workers.ts");
    expect(await entry("viewer", false)).not.toContain("pdf.ts");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("Glyphs' bindings bring in nothing the standalone graph must leave out", async () => {
  // The Global Constraints' target for Glyphs; what the runtime itself
  // still reaches (dialog.ts → speech alerts) is Task 3's to cut.
  const banned = (file: string) =>
    /^(sdk\/wren\/|shell\/file-manager\/|sdk\/system\/speech\/)/.test(file) ||
    file === "shell/app-providers.ts" ||
    file === "shell/wrap-app-provider.ts";
  const reach = (entries: string[]) =>
    inspectImportGraph({
      root: repository,
      entries,
      trusted: (name: string) =>
        name.startsWith("vendor/") || name.includes("node_modules/") || name.startsWith("../"),
    }).files.filter(banned);
  const bindings = await reachedBindings("apps/glyphs/manifest.ts", SERVICE_BINDINGS);
  const runtime = new Set(reach(["shell/platforms/macos-app/runtime.ts"]));
  expect(reach(bindings.map((row) => row.binding)).filter((file) => !runtime.has(file))).toEqual(
    [],
  );
});

test("every module that makes a link reaches the link opener's binding", async () => {
  // The producers of a link event's href (a Link's `linkHref`, styled
  // text's links): an app that has one must get the opener, or a click
  // throws "Link opener is not bound".
  for (const producer of [
    "sdk/gui/internal/widgets/link.ts",
    "sdk/gui/internal/styled-text-state.ts",
    "sdk/gui/styled-document.ts",
    "sdk/gui/internal/widgets/slide.ts",
    "sdk/lib/gecko/web-content.ts",
  ]) {
    const reached = named(await reachedBindings(producer, SERVICE_BINDINGS));
    expect(reached).toContain("link-opener.ts");
  }
});

test("an app whose services start workers is given the worker host; one with none is not", async () => {
  expect(named(await reachedBindings("apps/atlas/manifest.ts", SERVICE_BINDINGS))).toContain(
    "workers.ts",
  );
  expect(
    named(await reachedBindings(`${FIXTURES}/typed-speech-app.ts`, SERVICE_BINDINGS)),
  ).not.toContain("workers.ts");
});

test("an app that speaks is given the speech synthesis worker", async () => {
  expect(named(await reachedBindings("apps/text/manifest.ts", SERVICE_BINDINGS))).toContain(
    "speech-synthesis.ts",
  );
});

test("a package that carries Setup lets its programs install discs; one without leaves it unbound", async () => {
  expect(named(await reachedBindings("apps/installer/manifest.ts", SERVICE_BINDINGS))).toContain(
    "disc-installer.ts",
  );
  // A program reaches Program.disc through sdk/system/program.ts, but only
  // Setup can install: without it the seam stays unavailable, saying so.
  expect(named(await reachedBindings("sdk/system/program.ts", SERVICE_BINDINGS))).not.toContain(
    "disc-installer.ts",
  );
});
