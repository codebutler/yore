// Every way to start a Windows or Mac program goes through one of two gates
// (berrrywine/may-start.ts, executor/may-start.ts), and only they say what it may
// have. Read from the sources: a new way to start an engine changes this file,
// and with it the review.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "generated") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.[jt]sx?$/.test(name) && !/(?:\.test|-test|\.typecheck)\.[jt]sx?$/.test(name))
      out.push(path);
  }
  return out;
}

const code = ["apps", "sdk", "shell"]
  .flatMap((dir) => sources(join(ROOT, dir)))
  .map((path) => ({
    file: relative(ROOT, path),
    text: readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""),
  }));

/** Each match of `pattern` in the sources, as "file: first group". */
const found = (pattern: RegExp, among = code) =>
  among
    .flatMap(({ file, text }) => [...text.matchAll(pattern)].map((m) => `${file}: ${m[1] ?? ""}`))
    .sort();

/** The two gates and who takes something from them: `allowed` and `places` are
 *  words of others, too. */
const atGates = code.filter(
  ({ file, text }) => file.endsWith("/may-start.ts") || text.includes('/may-start.ts"'),
);

test("each engine is started in one place", () => {
  expect(found(/new URL\(\s*"([^"]*(?:executor-worker|guest-worker)[^"]*)"/g)).toEqual([
    "apps/berrrywine/wine-worker-shell.ts: ./worker/guest-worker.ts",
    "apps/executor/executor-window.ts: ./executor-worker.ts",
  ]);
  expect(found(/(?<!function )\b(createExecutorDriver|createWineWorkerDriver)\(/g)).toEqual([
    "apps/berrrywine/engine.ts: createWineWorkerDriver",
    "apps/executor/index.ts: createExecutorDriver",
    "apps/executor/index.ts: createExecutorDriver",
  ]);
});

test("the question is asked by the two gates", () => {
  expect(found(/(?<!function )\b(emulatedAccess)\(/g)).toEqual([
    "apps/berrrywine/may-start.ts: emulatedAccess",
    "apps/executor/may-start.ts: emulatedAccess",
  ]);
  // What a Mac is started with comes from its gate.
  expect(found(/\bgate\.(\w+)\(/g).filter((it) => it.startsWith("apps/executor/"))).toEqual([
    "apps/executor/index.ts: browser",
    "apps/executor/index.ts: mayStart",
  ]);
});

test("on Linux too a Windows program is started with what the gate says", () => {
  const linux = "shell/platforms/linux-programs/berrrywine";
  expect(found(/(?<!function )\b(allowed)\(/g, atGates)).toEqual([
    "apps/berrrywine/may-start.ts: allowed",
    `${linux}/index.ts: allowed`,
  ]);
  expect(found(/(?<!function )\b(openPlaces)\(/g)).toEqual([`${linux}/index.ts: openPlaces`]);
  // The help viewer, which gets nothing of the user's; a file; the catalog's.
  expect(found(/\bplaces\.(start)\(/g, atGates)).toEqual(
    Array.from({ length: 3 }, () => `${linux}/index.ts: start`),
  );
});

test("on Linux too a Mac program is started with what the gate says", () => {
  const linux = "shell/platforms/linux-programs/executor";
  expect(found(/(?<!function )\b(createMacGate|macCommand)\(/g)).toEqual([
    "apps/executor/index.ts: createMacGate",
    `${linux}/index.ts: createMacGate`,
    `${linux}/index.ts: macCommand`,
  ]);
  expect(found(/\bgate\.(\w+)\(/g).filter((it) => it.startsWith(linux))).toEqual([
    `${linux}/index.ts: browser`,
    `${linux}/index.ts: mayStart`,
  ]);
});

test("only the gates give a program the user’s files", () => {
  // access: "files", access = "files", or started("files", …
  expect(
    found(/\b(?:access(?::| =)|started\()\s*("files")/g).filter((it) => it.startsWith("apps/")),
  ).toEqual(['apps/berrrywine/may-start.ts: "files"']);
  expect(found(/\b(it\.ours\s*\?\s*"files")/g)).toHaveLength(1);
});

test("every drive is made of the one view", () => {
  // What each drive serves from: in the Executor app the mounts say it.
  // A backing that wraps what it was given ({ ...vfs, … }) still serves from it.
  const made = found(/\b(?:vfsSyncBacking|macVolumeBacking)\(\s*(?:\{\s*\.\.\.)?(\w+(?:\.\w+)?)/g);
  expect(made.filter((it) => /^apps\/(berrrywine|executor)\//.test(it))).toEqual([
    "apps/berrrywine/wine-worker-shell.ts: programView",
    "apps/berrrywine/wine-worker-shell.ts: programView",
    "apps/executor/mac-volume-backing.ts: vfs",
    "apps/executor/mac-volume-backing.ts: vfs",
    "apps/executor/mac-volume-servicer.ts: spec.files",
  ]);
  expect(found(/\brootDir: [\w."()/]+,\s*files: (\w+)/g)).toEqual([
    "apps/executor/executor-window.ts: programView",
    "apps/executor/may-start.ts: programView",
    "apps/executor/may-start.ts: programView",
    "apps/executor/may-start.ts: programView",
  ]);
});

test("Wine starts no second program inside a running one", () => {
  // Its engine asks the host's shell for one, and there is none.
  expect(found(/\b(wineShell|launchVfsExe)\b/g)).toEqual([]);
});
