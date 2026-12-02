// The packaged macOS app's file stack on disposable files, the same under
// Bun and ScriptC: Yore attributes, held files, and the real-file backend
// over the shared SQLite records (#2558, #2621). Prints one line per check.
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../../../sdk/platform/native/real-files.ts";
import type {
  RealFileAttributes,
  RealFileOperations,
} from "../../../../../sdk/platform/real-files.ts";
import type { SqliteFileHost } from "../../../../../sdk/system/files/internal/backends/sqlite-host.ts";
import { createRealFileSystem } from "../../../../../sdk/system/files/internal/real-file-system.ts";
import {
  createSqliteRealFileRecords,
  type RealFileRecords,
} from "../../../../../sdk/system/files/internal/real-file-records.ts";

interface Host {
  readonly sqlite: SqliteFileHost;
  readonly attributes: RealFileAttributes | null;
  readonly inodePath: (device: number, inode: number) => Promise<string | null>;
}

function codeOf(error: unknown): string {
  const code: unknown =
    typeof error === "object" && error !== null ? Reflect.get(error, "code") : null;
  return typeof code === "string" ? code : "none";
}

function iconText(icon: { base: string; inside?: string } | null | undefined): string {
  if (!icon) return "none";
  return icon.inside === undefined ? icon.base : `${icon.base}/${icon.inside}`;
}

async function failureCode(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "none";
  } catch (error) {
    return codeOf(error);
  }
}

export async function exerciseRealFiles(host: Host): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "yore-real-files-probe-")));
  try {
    await run(host, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function run(host: Host, root: string): Promise<void> {
  const { attributes } = host;
  if (!attributes) throw new Error("no attribute binding");
  const home = join(root, "home");
  const docs = join(home, "Documents");
  const appData = join(root, "app-support");
  mkdirSync(docs, { recursive: true });
  mkdirSync(appData, { recursive: true });

  // ── Yore attributes ──
  const probe = join(docs, "probe.txt");
  writeFileSync(probe, "x");
  console.log(`attributes support ${await attributes.support(probe)}`);
  const value = new Uint8Array([0x09, 0x00, 0x17, 0xff]);
  await attributes.set(probe, "id", value);
  const back = await attributes.get(probe, "id");
  console.log(`attributes roundtrip ${String(!!back && back.join(",") === value.join(","))}`);
  console.log(`attributes list ${(await attributes.list(probe)).join(",")}`);
  await attributes.remove(probe, "id");
  await attributes.remove(probe, "id");
  console.log(`attributes removed ${String((await attributes.get(probe, "id")) === null)}`);
  console.log(
    `attributes missing file ${await failureCode(() => attributes.get(join(docs, "none"), "id"))}`,
  );

  // ── Held files ──
  const ops: RealFileOperations = {
    ...bunRealFileOperations(host.inodePath, { attributes }),
    homeDirectory: () => home,
  };
  const held = join(docs, "held.txt");
  writeFileSync(held, "held");
  const hold = await ops.hold?.(held);
  console.log(`hold links ${String(hold?.stat()?.links)}`);
  unlinkSync(held);
  console.log(`hold after delete links ${String(hold?.stat()?.links)}`);
  hold?.close();
  console.log(`hold closed ${hold?.stat() === null ? "null" : "open"}`);
  console.log(`hold directory ${(await ops.hold?.(docs)) === null ? "null" : "held"}`);

  // ── Identity over the shared records ──
  const recordsPath = join(appData, "files.sqlite3");
  const open: RealFileRecords[] = [];
  const records = () => {
    const opened = createSqliteRealFileRecords(recordsPath, host.sqlite);
    open.push(opened);
    return opened;
  };
  const session = (withAttributes = true) =>
    createRealFileSystem({
      ops: withAttributes ? ops : { ...ops, attributes: undefined },
      appDataRoot: appData,
      records: records(),
    });
  try {
    const doc = join(docs, "doc.txt");
    const first = session();
    const id = (await first.writeText(doc, "one")).id ?? "";
    await first.writeText(doc, "two");
    await first.writeById(id, { type: "note", body: "three" });
    console.log(`saves keep the id ${String((await first.stat(doc))?.id === id)}`);
    await first.patch(doc, { icon: { base: "px-note" } });
    console.log(`fields ${iconText((await first.stat(doc))?.icon)}`);

    const second = session();
    console.log(`next session id ${String((await second.stat(doc))?.id === id)}`);
    console.log(`next session body ${String((await second.statById(id))?.body)}`);
    console.log(`next session icon ${iconText((await second.stat(doc))?.icon)}`);

    const renamed = join(docs, "renamed.txt");
    renameSync(doc, renamed);
    console.log(`external rename followed ${String((await session().pathFor(id)) === renamed)}`);
    const moved = await ops.stat(renamed);
    const found = moved ? await ops.pathOfInode(moved.device, moved.inode) : null;
    console.log(`inode path ${String(found === renamed)}`);

    const copied = join(docs, "copy.txt");
    const copy = await session().copy(renamed, copied);
    console.log(`copy new id ${String(copy.id !== id)}`);
    console.log(`copy icon ${iconText(copy.icon)}`);

    // Another app's atomic save while no session runs: the old id names
    // nothing, a stale save is refused, and the file there keeps its bytes.
    writeFileSync(join(docs, ".theirs"), "theirs");
    renameSync(join(docs, ".theirs"), renamed);
    const third = session();
    console.log(`replaced id resolves ${String((await third.statById(id)) !== null)}`);
    console.log(
      `replaced write ${await failureCode(() => third.writeById(id, { type: "note", body: "stale" }))}`,
    );
    console.log(`replaced bytes ${await third.readText(renamed)}`);
    console.log(`replacement new id ${String((await third.stat(renamed))?.id !== id)}`);

    // A volume without attributes keeps the same ids and the fields in the
    // records; a session with attributes reads those fields too.
    const folder = await session().mkdir(join(docs, "Folder"), {
      icon: { base: "px-folder", inside: "px-mail" },
    });
    console.log(`folder icon ${iconText(folder.icon)}`);
    const plain = join(docs, "plain.txt");
    const recordsOnly = session(false);
    const plainId = (await recordsOnly.writeText(plain, "one")).id ?? "";
    await recordsOnly.writeText(plain, "two");
    await recordsOnly.patch(plain, { icon: { base: "px-file-text", inside: "px-note" } });
    const withAttributes = session();
    console.log(
      `records-only id agrees ${String((await withAttributes.stat(plain))?.id === plainId)}`,
    );
    console.log(`records-only icon ${iconText((await withAttributes.stat(plain))?.icon)}`);
    console.log(`records-only xattrs ${(await attributes.list(plain)).join(",") || "none"}`);
  } finally {
    for (const records of open) records.close();
  }
}
