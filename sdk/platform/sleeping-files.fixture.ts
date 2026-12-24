// A test fixture: real files of which some do not answer, as behind a server
// that is gone, or cannot be looked at.
import { chmod, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { YoreError } from "../std/errors.ts";
import { brokenBy } from "./native/real-files.ts";
import type { RealFileOperations } from "./real-files.ts";

export function sleepingFiles(files: RealFileOperations) {
  const asleep = new Map<string, { readonly answer: Promise<void>; readonly wake: () => void }>();
  const broken = new Set<string>();
  const cut = new Set<string>();
  /** How often each was asked about. */
  const asked = new Map<string, number>();
  async function answer(path: string): Promise<void> {
    asked.set(path, (asked.get(path) ?? 0) + 1);
    await asleep.get(path)?.answer;
    if (broken.has(path)) throw new YoreError(`EIO: ${path}`, "EIO");
  }
  const ops: RealFileOperations = {
    ...files,
    async stat(path) {
      await answer(path);
      const found = await files.stat(path);
      if (!found?.link || !cut.has(path)) return found;
      const { link } = found;
      const why = brokenBy(new YoreError(`ENOTCONN: ${path}`, "ENOTCONN"));
      return { ...link, kind: "file", size: 0, modifiedAt: 1, link: { ...link, broken: why } };
    },
    async names(path) {
      await answer(path);
      return files.names(path);
    },
  };
  return {
    ops,
    asked: (path: string) => asked.get(path) ?? 0,
    sleep(path: string) {
      let wake = () => {};
      const answer = new Promise<void>((resolve) => {
        wake = resolve;
      });
      asleep.set(path, { answer, wake });
    },
    wake(path: string) {
      asleep.get(path)?.wake();
      asleep.delete(path);
    },
    break: (path: string) => void broken.add(path),
    /** What the link at `path` leads to is behind a server that is gone. */
    cut: (path: string) => void cut.add(path),
  };
}

/** Puts links into `folder` that cannot be followed: to nothing, round to
 *  itself, into a folder that is closed to the user. That one is made in
 *  `beside`; `open` opens it again. */
export async function brokenLinks(folder: string, beside: string) {
  const closed = join(beside, "closed");
  await mkdir(closed);
  await symlink("not there", join(folder, "nowhere"));
  await symlink("round", join(folder, "round"));
  await symlink(join(closed, "key"), join(folder, "shut.txt"));
  await chmod(closed, 0o000);
  return {
    names: ["nowhere", "round", "shut.txt"],
    open: () => chmod(closed, 0o700),
  };
}

/** Whether `work` is still not done after a while. */
export async function isWaiting(work: Promise<unknown>, ms = 100): Promise<boolean> {
  const late = Symbol("late");
  const after = new Promise((resolve) => setTimeout(resolve, ms, late));
  return (await Promise.race([work, after])) === late;
}
