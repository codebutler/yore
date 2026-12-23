// In-memory archives for tests: what a program opens with Archive when a test
// put one there (Fake.archives). The reader is the library's own
// (sdk/lib/archive.ts) over a backend that holds text, extracting into the
// test's files, so only what an archive holds is made up here. Not imported by
// app code.

import { stub } from "../bindings/define.ts";
import { Archive } from "../generated/lib/archive/Archive.ts";
import { wrapArchiveReader } from "../generated/lib/archive/host.ts";
import type { ArchiveReader } from "../../lib/archive.ts";
import {
  encryptedError,
  notAnArchive,
  type Backend,
  type BackendEntry,
} from "../../lib/archive/internal/backends.ts";
import type { ExtractTarget } from "../../lib/archive/internal/extract.ts";
import { makeReader, type ReaderOptions } from "../../lib/archive/internal/make-reader.ts";
import { YoreError } from "../../std/errors.ts";
import { promiseFrom } from "../../std/promise.ts";
import { vfsFolder } from "../../system/files/internal/vfs-folders.ts";

/** The test's files, as the archives use them. */
export interface TestArchiveFiles {
  read(path: string): string | null;
  write(path: string, text: string): void;
  mkdir(path: string): void;
}

/** What the archives of a test are built on. */
export interface TestArchivesOptions {
  readonly files: TestArchiveFiles;
  /** What is at `path`: "folder", a file's type, or null when nothing is. */
  typeAt(path: string): string | null;
  uniqueName(folder: string, name: string): string;
  /** Lets the test step into a file call (Fake.files.onNext, failNext). */
  gate(operation: "read" | "write" | "uniqueName"): Promise<void>;
  /** Tells the program of a file done, and waits until it has heard. */
  readonly report: NonNullable<ReaderOptions["report"]>;
  /** The test's clock: when an archive's files were last changed. */
  now(): number;
}

/** The archives of one test run. */
export interface TestArchives {
  /** Puts an archive holding `files` (path inside → text) at `path`. */
  add(path: string, files: Readonly<Record<string, string>>): void;
  /** Encrypts the files of the archive at `path`. */
  lock(path: string, password: string): void;
  /** Gives the file `inside` the archive at `path` an icon. */
  icon(path: string, inside: string, url: string): void;
  openFile(path: string, signal?: AbortSignal): Promise<ArchiveReader>;
  open(bytes: Uint8Array, signal?: AbortSignal): ArchiveReader;
  readonly binding: ReturnType<typeof stub<typeof Archive>>;
  /** No archives, and the open ones closed (between tests). */
  reset(): void;
}

interface TestArchive {
  /** The path it was put at, which its URLs name. */
  readonly path: string;
  readonly entries: readonly BackendEntry[];
  readonly icons: Map<string, string>;
  password: string | null;
}

const encoder = new TextEncoder();

/** A file's path inside an archive, as the library lists it. */
function insidePath(path: string): string {
  const parts = path.split("/").filter((part) => part && part !== ".");
  if (!parts.length || path.endsWith("/"))
    throw new YoreError(`"${path}" does not name a file.`, "EINVAL");
  return parts.join("/");
}

/** An archive's files as the library's reader asks for them; null is a file that is no archive. */
function backendOver(archive: TestArchive | null): Backend {
  let given: string | null = null;
  return {
    list: () =>
      promiseFrom(() => {
        if (!archive) throw notAnArchive();
        return [...archive.entries];
      }),
    extract: (entry) =>
      promiseFrom(() => {
        if (archive && archive.password !== null && given !== archive.password)
          throw encryptedError(given !== null);
        return new Uint8Array(entry.ref as Uint8Array);
      }),
    resourceFork: () => promiseFrom(() => null),
    hasEncryptedData: () => promiseFrom(() => (archive?.password ?? null) !== null),
    usePassword: (password) =>
      promiseFrom(() => {
        given = password;
      }),
    close: () => {},
  };
}

export function createTestArchives(options: TestArchivesOptions): TestArchives {
  const { files } = options;
  // By the text of the archive's file, which nothing else has: a copy or a
  // renamed file is still the archive, and one written over is not.
  const archives = new Map<string, TestArchive>();
  let serial = 0;
  let lifetime = new AbortController();

  const target: ExtractTarget = {
    typeAt: (path) => promiseFrom(() => options.typeAt(path)),
    isWritable: (path) => `${path}/`.startsWith(`${vfsFolder("home")}/`),
    mkdir: (path) =>
      promiseFrom(() => {
        const there = options.typeAt(path);
        if (there !== null && there !== "folder") throw new YoreError(`EEXIST: ${path}`, "EEXIST");
        files.mkdir(path);
      }),
    uniqueName: async (folder, name) => {
      await options.gate("uniqueName");
      return options.uniqueName(folder, name);
    },
    prepare: async (_entry, file) => {
      const text = await file.text();
      return async (path) => {
        await options.gate("write");
        files.write(path, text);
      };
    },
  };

  const at = (path: string): TestArchive => {
    const archive = archives.get(files.read(path) ?? "");
    if (!archive) throw new YoreError(`There is no archive at ${path}.`, "NOT_FOUND");
    return archive;
  };

  const openText = (text: string, signal?: AbortSignal): ArchiveReader => {
    const archive = archives.get(text) ?? null;
    return makeReader(backendOver(archive), {
      signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
      target,
      icon: async (entry, read) => {
        const url = archive?.icons.get(entry.path);
        if (url === undefined) return null;
        await read(entry.path); // A locked file's icon cannot be read.
        return url;
      },
      url: (path) => `fake-archive:${archive?.path ?? ""}/${path}`,
      report: options.report,
    });
  };

  const state: TestArchives = {
    add(path, inside) {
      const bodies = new Map(Object.entries(inside).map(([p, text]) => [insidePath(p), text]));
      const mtime = options.now();
      const entries = [...bodies]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([p, text]): BackendEntry => {
          const slash = p.lastIndexOf("/");
          const ref = encoder.encode(text);
          return {
            name: p.slice(slash + 1),
            size: ref.length,
            mtime,
            dir: slash < 0 ? "" : p.slice(0, slash),
            path: p,
            ref,
          };
        });
      const text = `Fake archive ${String(++serial)}`;
      archives.set(text, { path, entries, icons: new Map(), password: null });
      files.write(path, text);
    },
    lock(path, password) {
      at(path).password = password;
    },
    icon(path, inside, url) {
      const archive = at(path);
      const file = insidePath(inside);
      if (!archive.entries.some((entry) => entry.path === file))
        throw new YoreError(`There is no "${inside}" in the archive at ${path}.`, "NOT_FOUND");
      archive.icons.set(file, url);
    },
    async openFile(path, signal) {
      await options.gate("read");
      const text = files.read(path);
      if (text === null) throw new Error(`ENOENT: ${path}`);
      return openText(text, signal);
    },
    open: (bytes, signal) => openText(new TextDecoder().decode(bytes), signal),
    binding: stub(Archive, {
      open: ({ source }, caller) => wrapArchiveReader.wrap(state.open(source, caller.signal)),
      openFile: async ({ path }, caller) =>
        wrapArchiveReader.wrap(await state.openFile(path, caller.signal)),
    }),
    reset() {
      lifetime.abort();
      lifetime = new AbortController();
      archives.clear();
    },
  };
  return state;
}
