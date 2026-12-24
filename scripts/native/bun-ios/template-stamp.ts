#!/usr/bin/env bun
// The stamp an iOS Bun template carries beside it (`<template>.stamp.json`):
// which commit it was linked from, and a hash of every native source that
// feeds it (yore-native, the Skia bindings, Yoga's bridge, the entry, the
// Skia and Yoga pins, and the scripts that hold its compile flags, features
// and exports). build-natives.sh writes it; build-app.ts and
// build-ios-desktop.ts compare it with the checkout before they compile, so
// an app is never built against a template linked from other native code
// without saying so.
//
// A template is a few minutes of LTO link that every iOS build reuses, so it
// outlives the checkout it was linked from. Before the stamp, a shared
// template a day old silently lacked a merged native change (#2887's text
// input traits), and every iOS build tested the old behaviour.
//
//   template-stamp.ts snapshot <file>                 hash the sources before a link
//   template-stamp.ts seal <snapshot> <template> <target>   write the stamp after it
//   template-stamp.ts check <template>                compare the stamp with this checkout
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** A template input, relative to the checkout: a file, or a directory whose
 *  files all count, less those `match` rejects and those under `exclude`
 *  (paths inside it). */
export interface TemplateSource {
  readonly path: string;
  readonly match?: RegExp;
  readonly exclude?: readonly string[];
}

/** yore-native's modules an iOS template never compiles: lib.rs gates each on
 *  `target_os = "macos"` or on a feature build-natives.sh does not enable
 *  (it builds `input,skia,rtc`), and the binaries need `probes`. Leaving them out
 *  keeps a macOS-only edit from marking every iOS template stale;
 *  template-stamp.test.ts holds lib.rs to it. */
export const MACOS_ONLY_MODULES: readonly string[] = [
  "src/bin",
  "src/macos",
  "src/probes",
  "src/webgl",
  "src/webgl.rs",
];

/** What feeds a template. The build scripts are inputs too: they hold the
 *  cargo features, the compile flags, the frameworks and the export filter. */
export const TEMPLATE_SOURCES: readonly TemplateSource[] = [
  { path: "sdk/platform/native/yore-native/Cargo.toml" },
  { path: "sdk/platform/native/yore-native/Cargo.lock" },
  {
    path: "sdk/platform/native/yore-native/src",
    exclude: MACOS_ONLY_MODULES.map((module) => module.slice("src/".length)),
  },
  { path: "sdk/platform/native/skia", match: /\.(?:cc|h|bin)$/ },
  { path: "scripts/native/scriptc/yoga/bridge.cpp" },
  { path: "scripts/native/bun-ios/entry.c" },
  { path: "scripts/native/bun-ios/build-natives.sh" },
  { path: "scripts/native/bun-ios/relink-ios-template.sh" },
  { path: "vendor/skia/manifest.json" },
  { path: "vendor/skia/native.gn" },
  { path: "vendor/yoga/manifest.json" },
  { path: "vendor/libdatachannel/manifest.json" },
  { path: "scripts/native/build-rtc.mjs" },
];

/** The command that relinks a template, for the messages. */
export const RELINK_COMMAND =
  "scripts/native/bun-ios/build-natives.sh --target sim|device --out <dir> ... " +
  "(docs/native-desktop-manual.md#ios)";

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

function walk(root: string, directory: string, source: TemplateSource, out: string[]) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    const inside = relative(join(root, source.path), path).split("\\").join("/");
    if (source.exclude?.includes(inside)) continue;
    if (entry.isDirectory()) walk(root, path, source, out);
    else if (entry.isFile() && (!source.match || source.match.test(entry.name)))
      out.push(relative(root, path).split("\\").join("/"));
  }
}

/** Every file of `TEMPLATE_SOURCES` in `checkout`, sorted, relative to it.
 *  A missing source is an error: the list and the tree have drifted. */
export function templateSourceFiles(checkout = repository): string[] {
  const files: string[] = [];
  for (const source of TEMPLATE_SOURCES) {
    const path = join(checkout, source.path);
    if (statSync(path).isDirectory()) walk(checkout, path, source, files);
    else files.push(source.path);
  }
  return [...new Set(files)].sort();
}

/** The template's native sources as they are in `checkout`: each file's
 *  sha256, and one hash over the whole table. */
export function hashTemplateSources(checkout = repository): {
  sources: string;
  files: Record<string, string>;
} {
  const files: Record<string, string> = {};
  for (const path of templateSourceFiles(checkout))
    files[path] = sha256(readFileSync(join(checkout, path)));
  return { sources: tableHash(files), files };
}

function tableHash(files: Readonly<Record<string, string>>): string {
  return sha256(
    Object.keys(files)
      .sort()
      .map((path) => `${files[path] ?? ""}  ${path}\n`)
      .join(""),
  );
}

const stampSchema = z.object({
  schema: z.literal(1),
  target: z.enum(["sim", "device"]),
  /** The checkout's HEAD when it was linked. */
  commit: z.string(),
  /** Native sources that differed from that commit (uncommitted edits). */
  dirty: z.array(z.string()),
  /** When it was sealed (ISO 8601). */
  linked: z.string(),
  /** The template's own sha256, so a stamp left beside another template
   *  fails too. */
  template: z.string(),
  sources: z.string(),
  files: z.record(z.string(), z.string()),
});
export type TemplateStamp = z.infer<typeof stampSchema>;

const snapshotSchema = stampSchema.pick({ commit: true, dirty: true, sources: true, files: true });
type SourceSnapshot = z.infer<typeof snapshotSchema>;

/** Where `template`'s stamp is. */
export const stampPath = (template: string) => `${template}.stamp.json`;

/** How the native sources of `current` differ from those `stamp` was linked
 *  from: files whose contents changed, files new since, files gone since. */
export function compareTemplateSources(
  stamp: Pick<TemplateStamp, "files">,
  current: Readonly<Record<string, string>>,
): { changed: string[]; added: string[]; removed: string[] } {
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [path, hash] of Object.entries(current)) {
    const before = stamp.files[path];
    if (before === undefined) added.push(path);
    else if (before !== hash) changed.push(path);
  }
  for (const path of Object.keys(stamp.files)) if (!(path in current)) removed.push(path);
  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}

/** What `checkTemplate` found: a current template, or why it is not. */
export type TemplateCheck =
  | { readonly current: true; readonly stamp: TemplateStamp }
  | { readonly current: false; readonly message: string };

/** Compares `template`'s stamp with the native sources in `checkout`, and
 *  with `target` (a Simulator template is no device template) when given. */
export function checkTemplate(
  template: string,
  checkout = repository,
  target?: TemplateStamp["target"],
): TemplateCheck {
  let stamp: TemplateStamp;
  try {
    stamp = stampSchema.parse(JSON.parse(readFileSync(stampPath(template), "utf8")));
  } catch (error) {
    const why = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return {
      current: false,
      message: `${template} has no readable stamp (${stampPath(template)}: ${why ?? ""}). It was linked before stamps, or not by build-natives.sh, so nothing says which native sources it holds.`,
    };
  }
  if (target && stamp.target !== target)
    return {
      current: false,
      message: `${template} is a ${stamp.target === "sim" ? "Simulator" : "device"} template, and this is a ${target === "sim" ? "Simulator" : "device"} build.`,
    };
  const template256 = sha256(readFileSync(template));
  if (template256 !== stamp.template)
    return {
      current: false,
      message: `${template} is not the template its stamp describes (sha256 ${template256}, the stamp says ${stamp.template}): it was replaced without its stamp.`,
    };
  const now = hashTemplateSources(checkout);
  if (now.sources === stamp.sources) return { current: true, stamp };
  const { changed, added, removed } = compareTemplateSources(stamp, now.files);
  const lines = [
    ...changed.map((path) => `  changed  ${path}`),
    ...added.map((path) => `  new      ${path}`),
    ...removed.map((path) => `  gone     ${path}`),
  ];
  const dirty = stamp.dirty.length ? ` with uncommitted edits to ${stamp.dirty.join(", ")}` : "";
  return {
    current: false,
    message: `${template} is stale: it was linked ${stamp.linked} from ${stamp.commit}${dirty}, and ${String(lines.length)} native sources differ in this checkout:\n${lines.join("\n")}`,
  };
}

/** The flag that builds against a stale template anyway. */
export const ALLOW_STALE_FLAG = "--allow-stale-template";

/** Refuses to build against a template whose native sources differ from the
 *  checkout's, naming what differs and the relink command. With
 *  `allowStale` it prints the same and goes on. */
export function requireCurrentTemplate(
  template: string,
  {
    allowStale = false,
    checkout = repository,
    target,
    log = console.error,
  }: {
    allowStale?: boolean;
    checkout?: string;
    target?: TemplateStamp["target"];
    log?: (line: string) => void;
  } = {},
): void {
  const check = checkTemplate(template, checkout, target);
  if (check.current) return;
  if (allowStale) {
    log(`[ios-template] WARNING (${ALLOW_STALE_FLAG}): ${check.message}`);
    return;
  }
  throw new Error(
    `${check.message}\nRelink it: ${RELINK_COMMAND}\nOr pass ${ALLOW_STALE_FLAG} to build against it anyway.`,
  );
}

function git(args: string[], checkout: string): string {
  return execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
}

/** The sources as they are now, with the commit and its uncommitted native
 *  edits: taken before a link starts. */
export function snapshotTemplateSources(checkout = repository): SourceSnapshot {
  const { sources, files } = hashTemplateSources(checkout);
  // `-z`: one "XY path" entry per NUL, its leading status column intact.
  const dirty = execFileSync(
    "git",
    [
      "-C",
      checkout,
      "status",
      "--porcelain",
      "-z",
      "--",
      ...TEMPLATE_SOURCES.map((source) => source.path),
    ],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3))
    .sort();
  return { commit: git(["rev-parse", "HEAD"], checkout), dirty, sources, files };
}

/** Writes `template`'s stamp from the snapshot taken before its link, once
 *  the sources are confirmed unchanged since (an edit during a link makes a
 *  template of neither version). */
export function sealTemplate(
  snapshot: SourceSnapshot,
  template: string,
  target: TemplateStamp["target"],
  checkout = repository,
): TemplateStamp {
  const now = hashTemplateSources(checkout);
  if (now.sources !== snapshot.sources) {
    const { changed, added, removed } = compareTemplateSources(snapshot, now.files);
    throw new Error(
      `Native sources changed while the template was linked: ${[...changed, ...added, ...removed].join(", ")}. Relink.`,
    );
  }
  const stamp: TemplateStamp = {
    schema: 1,
    target,
    commit: snapshot.commit,
    dirty: snapshot.dirty,
    linked: new Date().toISOString(),
    template: sha256(readFileSync(template)),
    sources: snapshot.sources,
    files: snapshot.files,
  };
  const temporary = `${stampPath(template)}.tmp`;
  writeFileSync(temporary, JSON.stringify(stamp, null, 2) + "\n");
  renameSync(temporary, stampPath(template));
  return stamp;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "snapshot" && args[0]) {
    writeFileSync(args[0], JSON.stringify(snapshotTemplateSources(), null, 2) + "\n");
  } else if (
    command === "seal" &&
    args[0] &&
    args[1] &&
    (args[2] === "sim" || args[2] === "device")
  ) {
    const snapshot = snapshotSchema.parse(JSON.parse(readFileSync(args[0], "utf8")));
    const stamp = sealTemplate(snapshot, resolve(args[1]), args[2]);
    console.log(
      `[template-stamp] ${stampPath(resolve(args[1]))}: ${stamp.commit}${stamp.dirty.length ? " (dirty)" : ""}, sources ${stamp.sources.slice(0, 12)}`,
    );
  } else if (command === "check" && args[0]) {
    const check = checkTemplate(resolve(args[0]));
    if (check.current)
      console.log(`${args[0]}: current (linked ${check.stamp.linked} from ${check.stamp.commit})`);
    else {
      console.error(check.message);
      process.exitCode = 1;
    }
  } else {
    console.error(
      "usage: template-stamp.ts snapshot <file> | seal <snapshot> <template> sim|device | check <template>",
    );
    process.exitCode = 2;
  }
}
