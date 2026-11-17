// Run the native catalog sweep with a fresh desktop process and profile for
// each entry. A disc installer or dialog opened by one app cannot appear in
// the next app's screenshot. Like app-catalog-sweep.ts, this records initial
// launch and paint; it does not prove a feature journey or physical input.
//
//   YORE_SKIA_FFI_LIBRARY=<.../libyore-skia.dylib> \
//     bun scripts/native/app-catalog-isolated-sweep.ts <out-dir> \
//       [--apps id,id] [--kinds app,wallpaper,saver]
//
// Writes <out-dir>/report.json, <out-dir>/<id>.png and per-entry run logs.
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (!library) throw new Error("Set YORE_SKIA_FFI_LIBRARY to the built libyore-skia.dylib");
const out = process.argv[2];
if (!out)
  throw new Error("Usage: app-catalog-isolated-sweep.ts <out-dir> [--apps id,…] [--kinds kind,…]");
const flag = (name: string) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1]?.split(",").filter(Boolean) : undefined;
};
const only = flag("--apps");
const kinds = flag("--kinds") ?? ["app", "wallpaper", "saver"];
await mkdir(join(out, "entries"), { recursive: true });

// The catalog exists only in a composed app runtime. Discover it in a child
// process too: the supervisor owns no native desktop or network connection.
const listingDir = join(out, "entries", "_catalog");
await mkdir(listingDir, { recursive: true });
const listing = Bun.spawn(
  [
    process.execPath,
    join(import.meta.dir, "app-catalog-sweep.ts"),
    listingDir,
    "--kinds",
    kinds.join(","),
    "--list",
  ],
  { stdout: "pipe", stderr: "pipe" },
);
const [listingExit, listingOutput, listingErrors] = await Promise.all([
  listing.exited,
  new Response(listing.stdout).text(),
  new Response(listing.stderr).text(),
]);
await writeFile(join(listingDir, "run.log"), listingOutput + listingErrors);
const line = listingOutput.split("\n").find((value) => value.startsWith("[catalog-list] "));
if (listingExit !== 0 || !line) throw new Error("Could not discover the native app catalog");
const catalog = JSON.parse(line.slice("[catalog-list] ".length)) as {
  id: string;
  kind: string;
}[];
const entries = only ? catalog.filter((entry) => only.includes(entry.id)) : catalog;

interface Entry {
  id: string;
  label: string;
  kind: string;
  windows: number;
  titles: string[];
  refused: string[];
  errors: string[];
  openError: string | null;
  openMs: number;
  captureError: string | null;
}

const report: Entry[] = [];
console.log(`isolated sweep: ${String(entries.length)} entries (${kinds.join(", ")})`);
for (const entry of entries) {
  const dir = join(out, "entries", entry.id);
  await rm(dir, { recursive: true, force: true });
  await rm(join(out, `${entry.id}.png`), { force: true });
  await mkdir(dir, { recursive: true });
  const child = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "app-catalog-sweep.ts"),
      dir,
      "--apps",
      entry.id,
      "--kinds",
      entry.kind,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  let timedOut = false;
  const isTimedOut = (): boolean => timedOut;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 120_000);
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  clearTimeout(timeout);
  await writeFile(join(dir, "run.log"), stdout + stderr);
  let row: Entry | undefined;
  try {
    const records = JSON.parse(await readFile(join(dir, "report.json"), "utf8")) as Entry[];
    if (records.length === 1 && records[0]?.id === entry.id) row = records[0];
  } catch {
    // A startup failure or timeout has no child report; record it below.
  }
  row ??= {
    ...entry,
    label: entry.id,
    windows: 0,
    titles: [],
    refused: [],
    errors: [],
    openError: isTimedOut()
      ? "isolated sweep timed out"
      : `isolated sweep exited ${String(exitCode)}`,
    openMs: 0,
    captureError: "No screenshot was captured",
  };
  try {
    await copyFile(join(dir, `${entry.id}.png`), join(out, `${entry.id}.png`));
  } catch {
    row.captureError ??= "No screenshot was captured";
  }
  report.push(row);
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    `[isolated] ${entry.id.padEnd(22)} windows=${String(row.windows)} errors=${String(row.errors.length)}` +
      (row.openError ? ` open=${row.openError}` : "") +
      (row.captureError ? ` capture=${row.captureError}` : ""),
  );
}
