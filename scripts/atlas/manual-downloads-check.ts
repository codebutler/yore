// Atlas manual downloads: the files a person must fetch by hand (robots-forbidden,
// challenged or behind a login) and where each one goes on the NAS.
//
// The list is docs/superpowers/specs/atlas-manual-downloads.json. The checklist
// docs/superpowers/specs/2026-11-24-atlas-manual-downloads.md is generated from
// it (`--write-md`), and a test keeps the two in step. Append new entries to the
// JSON; never edit the .md by hand.
//
//   bun scripts/atlas/manual-downloads-check.ts            report present / missing / wrong size
//   bun scripts/atlas/manual-downloads-check.ts --mkdirs   create every destination folder
//   bun scripts/atlas/manual-downloads-check.ts --write-md regenerate the checklist
//   --root <dir>                                           check another root (default: the manifest's)
//
// This script never downloads anything.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export type SizeKind = "exact" | "approx" | "unknown";

export interface ManualFile {
  name: string;
  url?: string;
  size?: number;
  sizeKind?: SizeKind;
}

export interface ManualTree {
  /** Glob on file names (only `*` is special), matched anywhere under the folder. */
  pattern: string;
  /** How many files to expect, when known. */
  count?: number;
}

export interface ManualEntry {
  section: string;
  source: string;
  edition: string;
  title: string;
  adds: string;
  page: string;
  steps: string;
  signup?: string;
  gotchas?: string;
  licence: string;
  /** YYYY-MM-DD the owner fetched it into the folder; the checklist then shows it ticked. */
  obtained?: string;
  files: ManualFile[];
  tree?: ManualTree;
}

export interface ManualSection {
  id: string;
  title: string;
  intro: string;
}

export interface ManualManifest {
  root: string;
  checked: string;
  sections: ManualSection[];
  entries: ManualEntry[];
}

/** Approximate sizes may differ by this fraction before a file reads as wrong. */
export const APPROX_TOLERANCE = 0.15;

const HERE = dirname(fileURLToPath(import.meta.url));
export const MANIFEST_PATH = join(HERE, "../../docs/superpowers/specs/atlas-manual-downloads.json");
export const CHECKLIST_PATH = join(
  HERE,
  "../../docs/superpowers/specs/2026-11-24-atlas-manual-downloads.md",
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key];
  if (typeof value !== "string" || value === "")
    throw new Error(`${where}: "${key}" must be a non-empty string`);
  return value;
}

function optStr(record: Record<string, unknown>, key: string, where: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${where}: "${key}" must be a string`);
  return value;
}

function parseFile(value: unknown, where: string): ManualFile {
  if (!isRecord(value)) throw new Error(`${where}: a file must be an object`);
  const file: ManualFile = { name: str(value, "name", where) };
  const url = optStr(value, "url", where);
  if (url !== undefined) file.url = url;
  const kind = value["sizeKind"];
  if (kind !== undefined && kind !== "exact" && kind !== "approx" && kind !== "unknown") {
    throw new Error(`${where}: sizeKind must be exact, approx or unknown`);
  }
  const size = value["size"];
  if (size !== undefined) {
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
      throw new Error(`${where}: size must be a positive integer of bytes`);
    }
    if (kind === undefined || kind === "unknown")
      throw new Error(`${where}: a size needs sizeKind exact or approx`);
    file.size = size;
  } else if (kind === "exact" || kind === "approx") {
    throw new Error(`${where}: sizeKind ${kind} needs a size`);
  }
  file.sizeKind = file.size === undefined ? "unknown" : (kind as SizeKind);
  return file;
}

/** Parses and validates the manifest, so a bad append fails loudly. */
export function parseManifest(text: string): ManualManifest {
  const data: unknown = JSON.parse(text);
  if (!isRecord(data)) throw new Error("manifest: not an object");
  const sectionsRaw = data["sections"];
  const entriesRaw = data["entries"];
  if (!Array.isArray(sectionsRaw) || !Array.isArray(entriesRaw)) {
    throw new Error("manifest: sections and entries must be arrays");
  }
  const sections = sectionsRaw.map((s, i): ManualSection => {
    if (!isRecord(s)) throw new Error(`section ${String(i)}: not an object`);
    return {
      id: str(s, "id", `section ${String(i)}`),
      title: str(s, "title", `section ${String(i)}`),
      intro: str(s, "intro", `section ${String(i)}`),
    };
  });
  const sectionIds = new Set(sections.map((s) => s.id));
  const places = new Set<string>();
  const entries = entriesRaw.map((e, i): ManualEntry => {
    if (!isRecord(e)) throw new Error(`entry ${String(i)}: not an object`);
    const where = `entry ${String(i)}`;
    const section = str(e, "section", where);
    if (!sectionIds.has(section)) throw new Error(`${where}: unknown section "${section}"`);
    const source = str(e, "source", where);
    const edition = str(e, "edition", where);
    for (const part of [source, edition]) {
      if (!/^[a-z0-9][a-z0-9.-]*$/.test(part))
        throw new Error(`${where}: "${part}" must be lowercase letters, digits, dots and dashes`);
    }
    const place = `${source}/${edition}`;
    if (places.has(place)) throw new Error(`${where}: ${place} is listed twice`);
    places.add(place);
    const filesRaw = e["files"];
    if (!Array.isArray(filesRaw)) throw new Error(`${where}: files must be an array`);
    const entry: ManualEntry = {
      section,
      source,
      edition,
      title: str(e, "title", where),
      adds: str(e, "adds", where),
      page: str(e, "page", where),
      steps: str(e, "steps", where),
      licence: str(e, "licence", where),
      files: filesRaw.map((f, j) => parseFile(f, `${where} file ${String(j)}`)),
    };
    const signup = optStr(e, "signup", where);
    if (signup !== undefined) entry.signup = signup;
    const gotchas = optStr(e, "gotchas", where);
    if (gotchas !== undefined) entry.gotchas = gotchas;
    const obtained = optStr(e, "obtained", where);
    if (obtained !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(obtained))
        throw new Error(`${where}: obtained must be YYYY-MM-DD`);
      entry.obtained = obtained;
    }
    const tree = e["tree"];
    if (tree !== undefined) {
      if (!isRecord(tree)) throw new Error(`${where}: tree must be an object`);
      const t: ManualTree = { pattern: str(tree, "pattern", `${where} tree`) };
      const count = tree["count"];
      if (count !== undefined) {
        if (typeof count !== "number" || !Number.isInteger(count) || count <= 0)
          throw new Error(`${where}: tree count must be a positive integer`);
        t.count = count;
      }
      entry.tree = t;
    }
    if (entry.files.length === 0 && entry.tree === undefined)
      throw new Error(`${where}: needs files or a tree`);
    // Ungated sections: robots-forbidden or challenged downloads, and catalogue searches.
    if (section !== "blocked" && section !== "searches" && entry.signup === undefined)
      throw new Error(`${where}: a gated entry needs signup`);
    return entry;
  });
  return {
    root: str(data, "root", "manifest"),
    checked: str(data, "checked", "manifest"),
    sections,
    entries,
  };
}

export function loadManifest(path = MANIFEST_PATH): ManualManifest {
  return parseManifest(readFileSync(path, "utf8"));
}

/** The folder an entry's files go in. */
export function destination(root: string, entry: ManualEntry): string {
  return join(root, entry.source, entry.edition);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} kB`;
  return `${String(bytes)} B`;
}

function sizeText(file: ManualFile): string {
  if (file.size === undefined) return "size unknown";
  const exact = `${file.size.toLocaleString("en-US")} B`;
  return file.sizeKind === "exact"
    ? `${formatBytes(file.size)}, ${exact}`
    : `≈ ${formatBytes(file.size)}`;
}

/** Totals over the single files (trees are counted apart: their sizes are unknown). */
export function totals(manifest: ManualManifest): {
  files: number;
  knownBytes: number;
  unknownSize: number;
  trees: number;
  treeFiles: number;
} {
  let files = 0;
  let knownBytes = 0;
  let unknownSize = 0;
  let trees = 0;
  let treeFiles = 0;
  for (const entry of manifest.entries) {
    for (const file of entry.files) {
      files++;
      if (file.size === undefined) unknownSize++;
      else knownBytes += file.size;
    }
    if (entry.tree) {
      trees++;
      treeFiles += entry.tree.count ?? 0;
    }
  }
  return { files, knownBytes, unknownSize, trees, treeFiles };
}

export function renderMarkdown(manifest: ManualManifest): string {
  const t = totals(manifest);
  const out: string[] = [];
  out.push("# Atlas manual downloads");
  out.push("");
  out.push(
    "Generated from `docs/superpowers/specs/atlas-manual-downloads.json` by `bun scripts/atlas/manual-downloads-check.ts --write-md`. Edit the JSON, not this file.",
  );
  out.push("");
  out.push("**Check what is in place:** `bun scripts/atlas/manual-downloads-check.ts`");
  out.push("");
  out.push(`- Root: \`${manifest.root}/\``);
  out.push(
    "- One folder per source and edition: `<root>/<source-id>/<edition>/`. Each entry gives its exact folder.",
  );
  out.push("- Keep the original file names. Do not unzip anything.");
  out.push("- Login-gated downloads go in the same structure.");
  out.push(
    "- Done check: dropping a file in place is all there is to do. The script reports present, missing and wrong-size files; it compares sizes only where the size is exact, allows ±15% where it is approximate, and only looks for the file where it is unknown. `--mkdirs` creates every folder.",
  );
  out.push(
    `- ${String(t.files)} single files, ${formatBytes(t.knownBytes)} where the size is known (${String(t.unknownSize)} unknown), plus ${String(t.trees)} folders of many files (${t.treeFiles.toLocaleString("en-US")} tiles counted).`,
  );
  out.push(
    `- URLs, sizes and robots rules checked ${manifest.checked}. Atlas code never fetches any of these URLs.`,
  );
  for (const section of manifest.sections) {
    const entries = manifest.entries.filter((e) => e.section === section.id);
    if (entries.length === 0) continue;
    out.push("");
    out.push(`## ${section.title}`);
    out.push("");
    out.push(section.intro);
    out.push("");
    out.push("Highest value first.");
    for (const entry of entries) {
      const dest = destination(manifest.root, entry);
      out.push("");
      out.push(`### ${entry.title}`);
      out.push("");
      out.push(`- What it adds: ${entry.adds}`);
      out.push(`- Page: ${entry.page}`);
      out.push(`- Steps: ${entry.steps}`);
      if (entry.signup) out.push(`- Sign up: ${entry.signup}`);
      if (entry.gotchas) out.push(`- Gotchas: ${entry.gotchas}`);
      out.push(`- Licence: ${entry.licence}`);
      out.push(`- Destination: \`${dest}/\``);
      if (entry.obtained) out.push(`- Obtained: ${entry.obtained}`);
      out.push("");
      const box = entry.obtained ? "[x]" : "[ ]";
      for (const file of entry.files) {
        const where = file.url ? ` — ${file.url}` : "";
        out.push(`- ${box} \`${file.name}\` (${sizeText(file)})${where}`);
      }
      if (entry.tree) {
        const count = entry.tree.count
          ? `${entry.tree.count.toLocaleString("en-US")} files`
          : "file count unknown";
        out.push(`- ${box} the whole folder: files matching \`${entry.tree.pattern}\` (${count})`);
      }
    }
  }
  out.push("");
  return out.join("\n");
}

export type FileStatus = "present" | "missing" | "wrong-size";

export interface CheckRow {
  place: string;
  name: string;
  status: FileStatus | "partial";
  detail: string;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

export function checkFile(dir: string, file: ManualFile): { status: FileStatus; detail: string } {
  const path = join(dir, file.name);
  if (!existsSync(path)) return { status: "missing", detail: file.size ? sizeText(file) : "" };
  const actual = statSync(path).size;
  if (file.size !== undefined && file.sizeKind === "exact" && actual !== file.size) {
    return {
      status: "wrong-size",
      detail: `${actual.toLocaleString("en-US")} B, expected ${file.size.toLocaleString("en-US")} B`,
    };
  }
  if (
    file.size !== undefined &&
    file.sizeKind === "approx" &&
    Math.abs(actual - file.size) > file.size * APPROX_TOLERANCE
  ) {
    return {
      status: "wrong-size",
      detail: `${formatBytes(actual)}, expected about ${formatBytes(file.size)}`,
    };
  }
  return { status: "present", detail: formatBytes(actual) };
}

export function check(manifest: ManualManifest, root = manifest.root): CheckRow[] {
  const rows: CheckRow[] = [];
  for (const entry of manifest.entries) {
    const dir = destination(root, entry);
    const place = `${entry.source}/${entry.edition}`;
    for (const file of entry.files) {
      const result = checkFile(dir, file);
      rows.push({ place, name: file.name, ...result });
    }
    if (entry.tree) {
      const listed = new Set(entry.files.map((f) => f.name));
      const re = globToRegExp(entry.tree.pattern);
      const found = walk(dir).filter(
        (p) => re.test(p.slice(p.lastIndexOf("/") + 1)) && !listed.has(relative(dir, p)),
      );
      const want = entry.tree.count;
      const status =
        found.length === 0
          ? "missing"
          : want === undefined || found.length >= want
            ? "present"
            : "partial";
      const detail =
        want === undefined
          ? `${String(found.length)} files`
          : `${String(found.length)} of ${String(want)} files`;
      rows.push({ place, name: `(${entry.tree.pattern})`, status, detail });
    }
  }
  return rows;
}

export function makeFolders(manifest: ManualManifest, root = manifest.root): string[] {
  return manifest.entries.map((entry) => {
    const dir = destination(root, entry);
    mkdirSync(dir, { recursive: true });
    return dir;
  });
}

function main(argv: string[]): number {
  const manifest = loadManifest();
  const rootAt = argv.indexOf("--root");
  const root = rootAt >= 0 ? argv[rootAt + 1] : manifest.root;
  if (root === undefined) {
    console.error("--root needs a directory");
    return 2;
  }
  if (argv.includes("--write-md")) {
    writeFileSync(CHECKLIST_PATH, renderMarkdown(manifest));
    console.log(`wrote ${CHECKLIST_PATH}`);
    return 0;
  }
  if (argv.includes("--mkdirs")) {
    for (const dir of makeFolders(manifest, root)) console.log(dir);
    return 0;
  }
  if (!existsSync(root)) {
    console.error(`${root} does not exist (is the NAS mounted?)`);
    return 2;
  }
  const rows = check(manifest, root);
  const width = Math.max(...rows.map((r) => r.place.length));
  for (const row of rows) {
    console.log(`${row.status.padEnd(10)} ${row.place.padEnd(width)}  ${row.name}  ${row.detail}`);
  }
  const count = (s: CheckRow["status"]) => rows.filter((r) => r.status === s).length;
  console.log(
    `\n${String(count("present"))} present, ${String(count("partial"))} partial, ${String(count("missing"))} missing, ${String(count("wrong-size"))} wrong size`,
  );
  return count("wrong-size") > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
