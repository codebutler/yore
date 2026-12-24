import { open, readdir, lstat, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, join } from "node:path";
import type { ExternalDropFile, HeldFileDrop } from "../renderer/file-transfer-contract.ts";

/** A dropped item's name as Yore shows it. macOS file URLs decompose names
 * (NFD), so an "é" typed in Finder would otherwise arrive as "e" plus a
 * combining accent; the file system finds the file under either form. */
function droppedName(path: string): string {
  return basename(path).normalize("NFC");
}

/** What a dropped file's MIME type is, from its path (the host's table). */
export type DroppedFileMime = (path: string) => string;

/** Reads a dropped file (a folder: its tree). With `keepPath` each item
 *  carries its own path: a drop of files that stay where they are. */
export async function readDroppedFile(
  path: string,
  mimeOf: DroppedFileMime,
  keepPath = false,
): Promise<ExternalDropFile> {
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw new Error(`Symbolic links cannot be imported: ${path}`);
  if (info.isDirectory()) {
    const children: ExternalDropFile[] = [];
    for (const name of await readdir(path))
      children.push(await readDroppedFile(join(path, name), mimeOf, keepPath));
    return { name: droppedName(path), children, ...(keepPath ? { path } : {}) };
  }
  // Validate and read the same descriptor. O_NONBLOCK prevents a raced-in
  // FIFO from hanging admission before fstat can reject it.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!(await file.stat()).isFile())
      throw new Error(`Only regular file drops are supported: ${path}`);
    return {
      name: droppedName(path),
      mime: mimeOf(path),
      bytes: new Uint8Array(await file.readFile()),
      ...(keepPath ? { path } : {}),
    };
  } finally {
    await file.close();
  }
}

/** A promise drop's materialized files, from the native host (kind 27). */
interface PromisedFiles {
  root: string;
  paths?: string[];
  error?: string;
}

/** Own SDL's ordered drop batch, the native host's promise drops and all
 * asynchronous file reads. The renderer captures a target before reading;
 * retirement invalidates that exact receipt.
 *
 * Kinds: 13 begin, 14 over, 15 a dropped path, 16 dropped (or left) at x,y —
 * SDL's, 16 with a `token` when the files come from Yore, and with "late" as
 * its text when the other program never said which files they are. 43 let go at
 * x,y, its 15s and its 16 (with the same `number`) still to come: its target is
 * captured now, and what is there by then gets nothing. 26 a promise drop
 * accepted at x,y as `token`, its target captured now; 27 that drop's files,
 * materialized by the host into a temporary directory this side removes once
 * they are read. */
export function createExternalFileDrop(options: {
  over(x: number, y: number): boolean;
  hold(x: number, y: number): HeldFileDrop;
  cancel(): void;
  /** A dropped file's MIME type, from its path. */
  mimeOf: DroppedFileMime;
  /** Reads one dropped path; `stays` is true for files that stay where
   *  they are (SDL's dropped paths), false for a promise drop's temporary
   *  copies. */
  read?: (path: string, stays: boolean) => Promise<ExternalDropFile>;
  remove?: (root: string) => Promise<void>;
  onError(error: unknown): void;
  /** Hears the paths of a drop no target took (dropped where nothing takes
   *  files): a host may open them, as it opens a file dropped on its icon. */
  unclaimed?(paths: readonly string[]): void;
  /** Yore's files are the machine's own here: a target that takes them by path
   *  gets them so, before anything is read, a copy unless Yore dragged them. */
  byPath?: boolean;
}) {
  let paths: string[] = [];
  let generation = 0;
  let retired = false;
  const pending = new Set<Promise<void>>();
  /** What was let go on, by the number of a drop whose files are not known yet. */
  const held = new Map<number, HeldFileDrop>();
  const promised = new Map<
    number,
    { receipt: ((files: readonly ExternalDropFile[]) => boolean) | null; acquired: number }
  >();
  const reportingFailures: unknown[] = [];
  let closing: Promise<void> | null = null;
  const remove = options.remove ?? ((root: string) => rm(root, { recursive: true, force: true }));
  function report(error: unknown) {
    try {
      options.onError(error);
    } catch (failure) {
      reportingFailures.push(error, failure);
    }
  }
  function cancel() {
    generation++;
    paths = [];
    options.cancel();
  }
  function track(task: Promise<void>) {
    pending.add(task);
    void task.then(
      () => pending.delete(task),
      (error: unknown) => {
        pending.delete(task);
        report(error);
      },
    );
  }
  /** Reads `batch` and hands it to `receipt`, or reports why not. */
  async function deliver(
    batch: readonly string[],
    receipt: (files: readonly ExternalDropFile[]) => boolean,
    acquired: number,
    stays: boolean,
  ) {
    // Await every read even after one fails, so teardown never abandons IO.
    const read =
      options.read ??
      ((path: string, keep: boolean) => readDroppedFile(path, options.mimeOf, keep));
    const results = await Promise.allSettled(batch.map((path) => read(path, stays)));
    if (retired || generation !== acquired) return;
    const failures = results.flatMap((result): unknown[] =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) {
      try {
        cancel();
      } catch (error) {
        failures.push(error);
      }
      report(
        failures.length === 1
          ? failures[0]
          : new AggregateError(failures, "Could not read dropped files"),
      );
      return;
    }
    receipt(results.map((result) => (result as PromiseFulfilledResult<ExternalDropFile>).value));
  }
  function promisedFiles(token: number, text: string) {
    const entry = promised.get(token);
    promised.delete(token);
    let files: PromisedFiles;
    try {
      files = JSON.parse(text) as PromisedFiles;
    } catch {
      report(new Error("The native host sent an unreadable promise drop"));
      return;
    }
    track(
      (async () => {
        try {
          if (!entry) return;
          if (files.error !== undefined) {
            if (generation === entry.acquired) cancel();
            report(new Error(`Could not receive dropped files: ${files.error}`));
            return;
          }
          if (!entry.receipt || !files.paths?.length) {
            if (generation === entry.acquired) cancel();
            return;
          }
          await deliver(files.paths, entry.receipt, entry.acquired, false);
        } finally {
          await remove(files.root);
        }
      })(),
    );
  }
  function changed(): void {
    cancel();
    report(new Error("What you dropped them on changed. Try again."));
  }
  /** `batch` was let go on `place`; `own`: Yore dragged it. */
  function drop(place: HeldFileDrop, batch: readonly string[], own: boolean): void {
    if (retired) return;
    if (!batch.length) {
      cancel();
      return;
    }
    if (!place.isThere()) {
      changed();
      return;
    }
    if (options.byPath && place.dropPaths(batch, !own)) return;
    const receipt = place.accept();
    if (!receipt) {
      cancel();
      if (options.unclaimed)
        try {
          options.unclaimed(batch);
        } catch (error) {
          report(error);
        }
      return;
    }
    track(deliver(batch, receipt, generation, true));
  }
  return {
    /** Files are let go at x,y: answers what drops them, once they are known, on
     *  what is there now. */
    hold(x: number, y: number): (batch: readonly string[], own: boolean) => void {
      const place = options.hold(x, y);
      return (batch, own) => {
        drop(place, batch, own);
      };
    },
    event(kind: number, x: number, y: number, text: string, token = 0, number = 0): void {
      if (retired) return;
      if (kind === 13) cancel();
      else if (kind === 14) options.over(x, y);
      else if (kind === 15) paths.push(text);
      else if (kind === 26) {
        const receipt = options.hold(x, y).accept();
        if (!receipt) cancel();
        promised.set(token, { receipt, acquired: generation });
      } else if (kind === 27) promisedFiles(token, text);
      else if (kind === 43) held.set(number, options.hold(x, y));
      else if (kind === 16) {
        const place = held.get(number);
        held.delete(number);
        const batch = paths;
        paths = [];
        if (text === "late") {
          cancel();
          report(new Error("The other program did not answer. Try again."));
        } else if (!batch.length) cancel();
        else if (place || number === 0) drop(place ?? options.hold(x, y), batch, token !== 0);
        // It could not be told then what it was let go on.
        else changed();
      }
    },
    cancel,
    dispose(): Promise<void> {
      if (closing) return closing;
      retired = true;
      generation++;
      paths = [];
      held.clear();
      // The host deletes the directories of drops it never finished.
      promised.clear();
      // Publish retirement before entering user leave callbacks, which may
      // reenter dispose. Always settle acquired reads even if leave throws.
      return (closing = Promise.resolve().then(async () => {
        const failures: unknown[] = [];
        try {
          options.cancel();
        } catch (error) {
          failures.push(error);
        }
        const results = await Promise.allSettled(pending);
        failures.push(
          ...results.flatMap((result): unknown[] =>
            result.status === "rejected" ? [result.reason] : [],
          ),
        );
        failures.push(...reportingFailures);
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "External drop cleanup failed");
      }));
    },
  };
}
