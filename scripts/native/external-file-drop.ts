import { open, readdir, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, join } from "node:path";
import type { ExternalDropFile } from "../../sdk/platform/renderer/file-transfer-contract.ts";

export async function readDroppedFile(path: string): Promise<ExternalDropFile> {
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw new Error(`Symbolic links cannot be imported: ${path}`);
  if (info.isDirectory()) {
    const children: ExternalDropFile[] = [];
    for (const name of await readdir(path)) children.push(await readDroppedFile(join(path, name)));
    return { name: basename(path), children };
  }
  // Validate and read the same descriptor. O_NONBLOCK prevents a raced-in
  // FIFO from hanging admission before fstat can reject it.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!(await file.stat()).isFile())
      throw new Error(`Only regular file drops are supported: ${path}`);
    return {
      name: basename(path),
      mime: Bun.file(path).type || "application/octet-stream",
      bytes: new Uint8Array(await file.readFile()),
    };
  } finally {
    await file.close();
  }
}

/** Own SDL's ordered drop batch and all asynchronous file reads. The renderer
 * captures a target before reading; retirement invalidates that exact receipt. */
export function createExternalFileDrop(options: {
  over(x: number, y: number): boolean;
  accept(x: number, y: number): ((files: readonly ExternalDropFile[]) => boolean) | null;
  cancel(): void;
  read?: typeof readDroppedFile;
  onError(error: unknown): void;
}) {
  let paths: string[] = [];
  let generation = 0;
  let retired = false;
  const pending = new Set<Promise<void>>();
  const reportingFailures: unknown[] = [];
  let closing: Promise<void> | null = null;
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
  return {
    event(kind: number, x: number, y: number, path: string): void {
      if (retired) return;
      if (kind === 13) cancel();
      else if (kind === 14) options.over(x, y);
      else if (kind === 15) paths.push(path);
      else if (kind === 16) {
        const batch = paths;
        paths = [];
        const receipt = options.accept(x, y);
        if (!receipt || !batch.length) {
          cancel();
          return;
        }
        const acquired = generation;
        const task = (async () => {
          // Await every read even after one fails, so teardown never abandons IO.
          const results = await Promise.allSettled(batch.map(options.read ?? readDroppedFile));
          if (retired || generation !== acquired) return;
          const failures = results.flatMap((result) =>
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
          receipt(
            results.map((result) => (result as PromiseFulfilledResult<ExternalDropFile>).value),
          );
        })();
        pending.add(task);
        void task.then(
          () => pending.delete(task),
          (error) => {
            pending.delete(task);
            report(error);
          },
        );
      }
    },
    cancel,
    dispose(): Promise<void> {
      if (closing) return closing;
      retired = true;
      generation++;
      paths = [];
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
          ...results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
        );
        failures.push(...reportingFailures);
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "External drop cleanup failed");
      }));
    },
  };
}
