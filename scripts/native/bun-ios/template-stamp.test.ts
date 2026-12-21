// The iOS template stamp against a fixture checkout: a template sealed from
// the checkout is current, and each way of going stale (a changed, new or
// gone native source, a template replaced without its stamp, no stamp at
// all) is refused, naming what differs, unless the build allows it.
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ALLOW_STALE_FLAG,
  checkTemplate,
  compareTemplateSources,
  MACOS_ONLY_MODULES,
  requireCurrentTemplate,
  sealTemplate,
  snapshotTemplateSources,
  TEMPLATE_SOURCES,
  templateSourceFiles,
} from "./template-stamp.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A git checkout holding one file per template source (a directory gets two
 *  files, one of them a type its `match` leaves out), and a template linked
 *  from it. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "template-stamp-"));
  roots.push(root);
  const checkout = join(root, "checkout");
  for (const source of TEMPLATE_SOURCES) {
    if (/\.\w+$/.test(source.path)) write(join(checkout, source.path), `${source.path} v1`);
    else {
      write(join(checkout, source.path, "a.cc"), "a v1");
      write(join(checkout, source.path, "notes.md"), "notes");
    }
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args]);
  git("init", "-q");
  git("add", ".");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  const template = join(root, "template");
  writeFileSync(template, "template bytes");
  return { checkout, template };
}

const metal = "sdk/platform/native/yore-native/src/a.cc";

test("the sources are every listed file, less what a directory's match leaves out", () => {
  const { checkout } = fixture();
  const files = templateSourceFiles(checkout);
  expect(files).toContain("sdk/platform/native/yore-native/Cargo.toml");
  expect(files).toContain(metal);
  // yore-native/src takes every file; the Skia directory only .cc and .h.
  expect(files).toContain("sdk/platform/native/yore-native/src/notes.md");
  expect(files).not.toContain("sdk/platform/native/skia/notes.md");
  expect(files).toEqual([...files].sort());
});

test("a template sealed from the checkout is current", () => {
  const { checkout, template } = fixture();
  const stamp = sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  expect(stamp.dirty).toEqual([]);
  expect(stamp.commit).toMatch(/^[0-9a-f]{40}$/);
  const check = checkTemplate(template, checkout);
  expect(check.current).toBe(true);
  expect(() => {
    requireCurrentTemplate(template, { checkout });
  }).not.toThrow();
});

test("a changed native source makes it stale, naming the file and the relink", () => {
  const { checkout, template } = fixture();
  sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  write(join(checkout, metal), "a v2");
  const check = checkTemplate(template, checkout);
  expect(check.current).toBe(false);
  if (!check.current) expect(check.message).toContain(`changed  ${metal}`);
  expect(() => {
    requireCurrentTemplate(template, { checkout });
  }).toThrow(/build-natives\.sh/);
  expect(() => {
    requireCurrentTemplate(template, { checkout });
  }).toThrow(ALLOW_STALE_FLAG);
});

test("a new and a removed source are named too", () => {
  const { checkout, template } = fixture();
  sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  write(join(checkout, "sdk/platform/native/yore-native/src/ios/mod.rs"), "new");
  unlinkSync(join(checkout, "sdk/platform/native/skia/a.cc"));
  const check = checkTemplate(template, checkout);
  expect(check.current).toBe(false);
  if (!check.current) {
    expect(check.message).toContain("new      sdk/platform/native/yore-native/src/ios/mod.rs");
    expect(check.message).toContain("gone     sdk/platform/native/skia/a.cc");
  }
});

test("a source outside the list does not make it stale", () => {
  const { checkout, template } = fixture();
  sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  write(join(checkout, "sdk/platform/native/skia/notes.md"), "edited");
  write(join(checkout, "scripts/native/bun-ios/probe.ts"), "// not linked in");
  // yore-native's macOS-only modules are not compiled into an iOS template.
  write(join(checkout, "sdk/platform/native/yore-native/src/macos/menu_bar.rs"), "edited");
  write(join(checkout, "sdk/platform/native/yore-native/src/pdfkit.rs"), "edited");
  expect(checkTemplate(template, checkout).current).toBe(true);
  // The build script holds the features and flags: editing it does.
  write(join(checkout, "scripts/native/bun-ios/build-natives.sh"), "# features input,skia,rtc");
  expect(checkTemplate(template, checkout).current).toBe(false);
});

test("a Simulator template is refused for a device build", () => {
  const { checkout, template } = fixture();
  sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  expect(checkTemplate(template, checkout, "sim").current).toBe(true);
  const check = checkTemplate(template, checkout, "device");
  expect(check.current).toBe(false);
  if (!check.current) expect(check.message).toContain("Simulator template");
});

test("every module left out of the stamp is one an iOS template never compiles", () => {
  // lib.rs gates each on macOS or on a feature build-natives.sh's iOS build
  // (`--features input,skia`) does not enable; the binaries need `probes`.
  const crate = join(import.meta.dir, "../../../sdk/platform/native/yore-native");
  const lib = readFileSync(join(crate, "src/lib.rs"), "utf8");
  const natives = readFileSync(join(import.meta.dir, "build-natives.sh"), "utf8");
  expect(natives).toContain("--no-default-features --features input,skia ");
  for (const module of MACOS_ONLY_MODULES) {
    if (module === "src/bin") {
      const cargo = readFileSync(join(crate, "Cargo.toml"), "utf8");
      const bins = cargo.split("[[bin]]").slice(1);
      expect(bins.length).toBeGreaterThan(0);
      for (const bin of bins) expect(bin).toMatch(/required-features = \[[^\]]*"probes"/);
      continue;
    }
    const name = module.replace(/^src\//, "").replace(/\.rs$/, "");
    const gate = new RegExp(`#\\[cfg\\(([^\\]]*?)\\)\\]\\s*pub mod ${name};`, "s").exec(lib);
    expect(gate, `lib.rs declares ${name} behind a cfg`).not.toBeNull();
    const cfg = gate?.[1] ?? "";
    const macOnly = /target_os = "macos"/.test(cfg) && !/any\([^)]*target_os = "ios"/.test(cfg);
    const offFeature = /^feature = "(?:rtc|pdfkit|webgl|probes)"$/.test(cfg.trim());
    expect(macOnly || offFeature, `${name} is gated off iOS: ${cfg}`).toBe(true);
  }
});

test("allowing a stale template prints what differs and goes on", () => {
  const { checkout, template } = fixture();
  sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  write(join(checkout, metal), "a v2");
  const logged: string[] = [];
  requireCurrentTemplate(template, {
    checkout,
    allowStale: true,
    log: (line: string) => logged.push(line),
  });
  expect(logged.join("\n")).toContain(`changed  ${metal}`);
  expect(logged.join("\n")).toContain(ALLOW_STALE_FLAG);
});

test("a template with no stamp is refused", () => {
  const { checkout, template } = fixture();
  const check = checkTemplate(template, checkout);
  expect(check.current).toBe(false);
  if (!check.current) expect(check.message).toContain("no readable stamp");
});

test("a template replaced without its stamp is refused", () => {
  const { checkout, template } = fixture();
  sealTemplate(snapshotTemplateSources(checkout), template, "sim", checkout);
  writeFileSync(template, "another template");
  const check = checkTemplate(template, checkout);
  expect(check.current).toBe(false);
  if (!check.current) expect(check.message).toContain("replaced without its stamp");
});

test("uncommitted native edits are recorded, and an edit during the link refuses the seal", () => {
  const { checkout, template } = fixture();
  write(join(checkout, metal), "a dirty");
  const snapshot = snapshotTemplateSources(checkout);
  expect(snapshot.dirty).toEqual([metal]);
  write(join(checkout, metal), "a edited mid-link");
  expect(() => sealTemplate(snapshot, template, "sim", checkout)).toThrow(/changed while/);
});

test("compareTemplateSources sorts changed, added and removed", () => {
  expect(
    compareTemplateSources({ files: { a: "1", b: "1", c: "1" } }, { b: "2", a: "1", d: "1" }),
  ).toEqual({ changed: ["b"], added: ["d"], removed: ["c"] });
});
