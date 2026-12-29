// Small files of settings that several programs of Yore's read and write.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const SETTLE_MS = 100;

/** Replaces a file whole. */
export function replaceFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = join(dirname(path), `.${randomUUID()}`);
  try {
    writeFileSync(next, text, { mode: 0o600, flag: "wx" });
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

/** A file's text; "" where there is none. */
export function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  }
}

/** Hears a file change, or come; until the returned function runs. */
export function followFile(path: string, changed: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (name !== null && name !== basename(path)) return;
      timer ??= setTimeout(() => {
        timer = null;
        changed();
      }, SETTLE_MS);
    });
    watcher.on("error", (error) => {
      console.warn(`[kept-file] ${path} is not followed:`, String(error));
    });
    return () => {
      watcher.close();
      if (timer) clearTimeout(timer);
    };
  } catch (error) {
    console.warn(`[kept-file] ${path} is not followed:`, String(error));
    return () => {};
  }
}
