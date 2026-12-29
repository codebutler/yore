// The packaged macOS app's file stack on disposable files, the same under
// Bun and ScriptC: Yore attributes, held files, and the real-file backend
// over the shared SQLite records (#2558, #2621). Prints one line per check.
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bunRealFileOperations,
  type HeldDescriptor,
} from "../../../../../sdk/platform/native/real-files.ts";
import type {
  RealFileAttributes,
  RealFileOperations,
  RealStat,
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
  /** The runtime's production opener for holds. */
  readonly openHeld: (path: string) => Promise<HeldDescriptor | null>;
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
    ...bunRealFileOperations(host.inodePath, { attributes, openHeld: host.openHeld }),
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
      closed: { yore: [] },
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
    chmodSync(renamed, 0o000);
    const locked = moved ? await ops.pathOfInode(moved.device, moved.inode) : null;
    chmodSync(renamed, 0o644);
    // /.vol refuses a file the user cannot read: no path, and no error.
    console.log(`inode path without read permission ${String(locked)}`);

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

    // A volume without birth times: identity rests on held files. A save by
    // id works while the file is held; once another app deletes it and makes
    // another of the same length at its path, the old id names nothing.
    const birthless: RealFileOperations = {
      ...ops,
      stat: async (path) => withoutBirth(await ops.stat(path)),
      list: async (path) =>
        (await ops.list(path)).map((item) => ({ ...item, stat: noBirth(item.stat) })),
      hold: async (path) => {
        const held = await ops.hold?.(path);
        if (!held) return null;
        return {
          stat: () => {
            const now = held.stat();
            return now === null ? null : { ...noBirth(now), links: now.links };
          },
          close: () => {
            held.close();
          },
        };
      },
    };
    const heldSession = createRealFileSystem({
      ops: birthless,
      appDataRoot: appData,
      closed: { yore: [] },
      records: records(),
    });
    const note = join(docs, "held-doc.txt");
    const heldId = (await heldSession.writeText(note, "mine")).id ?? "";
    await heldSession.writeById(heldId, { type: "note", body: "mine 2" });
    console.log(`birthless save by id ${await heldSession.readText(note)}`);
    unlinkSync(note);
    writeFileSync(note, "THEM 2");
    console.log(
      `birthless stale write ${await failureCode(() => heldSession.writeById(heldId, { type: "note", body: "x" }))}`,
    );
    console.log(`birthless bytes ${await heldSession.readText(note)}`);
  } finally {
    for (const records of open) records.close();
  }
}

function noBirth(stat: RealStat): RealStat {
  const { kind, size, modifiedAt, device, inode } = stat;
  return { kind, size, modifiedAt, device, inode };
}

function withoutBirth(stat: RealStat | null): RealStat | null {
  return stat === null ? null : noBirth(stat);
}

/**
 * One half of the cross-runtime pass: `write` saves a document twice in
 * `dir` (its records in `dir/files.sqlite3`) and prints its id; `read`, run
 * by the other runtime, opens the same folder and records and checks the id
 * by path and by id, then saves by it; `check` (the first runtime again)
 * sees that save under the same id. `fifo` opens a FIFO at `dir/pipe` to hold
 * it, which must neither block nor hold it.
 */
export async function crossRuntime(host: Host, mode: string, folder: string): Promise<void> {
  // The path the host reports for it (/var is /private/var on macOS).
  const dir = realpathSync(folder);
  if (mode === "fifo") {
    // `dir/pipe` is a FIFO (build.mjs makes it): opening it must not block,
    // and the descriptor it gives is not a regular file, so nothing is held.
    const pipe = join(dir, "pipe");
    console.log(`fifo opener ${(await host.openHeld(pipe)) === null ? "null" : "held"}`);
    const ops = bunRealFileOperations(host.inodePath, {
      attributes: host.attributes,
      openHeld: host.openHeld,
    });
    console.log(`fifo hold ${(await ops.hold?.(pipe)) === null ? "null" : "held"}`);
    return;
  }
  const attributes = host.attributes;
  const ops: RealFileOperations = {
    ...bunRealFileOperations(host.inodePath, { attributes, openHeld: host.openHeld }),
    homeDirectory: () => dir,
  };
  const records = createSqliteRealFileRecords(join(dir, "files.sqlite3"), host.sqlite);
  try {
    const fs = createRealFileSystem({ ops, appDataRoot: dir, closed: { yore: [] }, records });
    const doc = join(dir, "shared.txt");
    const idFile = join(dir, "id.txt");
    if (mode === "write") {
      const id = (await fs.writeText(doc, "one")).id ?? "";
      await fs.writeById(id, { type: "note", body: "two" });
      writeFileSync(idFile, id);
      console.log(`cross write ${await fs.readText(doc)}`);
      return;
    }
    const id = readFileSync(idFile, "utf8");
    console.log(`cross ${mode} id by path ${String((await fs.stat(doc))?.id === id)}`);
    console.log(`cross ${mode} id resolves ${String((await fs.pathFor(id)) === doc)}`);
    if (mode === "read") await fs.writeById(id, { type: "note", body: "three" });
    console.log(`cross ${mode} body ${await fs.readText(doc)}`);
  } finally {
    records.close();
  }
}
