import { defined } from "../invariants.ts";
// An in-memory Sharing for tests: the computer name, file sharing, the shared
// folders and the web and shell serving switches, with no IndexedDB and no
// localStorage. Its four properties are cells of its own, so Sharing.fileSharing
// / sharedFolders and their on…Change events behave as on a desktop while
// the desktop's real ones (the page's bus properties) are never touched: a
// test run inside Wrench must not change what the user's desktop shares. Not
// imported by app code.

import { stub } from "../bindings/define.ts";
import { nul } from "../bindings/marshal.ts";
import { Sharing } from "../generated/system/sharing/Sharing.ts";
import { bindings as sharingBindings } from "../generated/system/sharing/host.ts";
import {
  isHiddenIn,
  isReservedIn,
  overlapOf,
  sharedPathIn,
} from "../../system/sharing/internal/reserved.ts";
import type { ShareAnswer } from "../../system/sharing.ts";
import { vfsAppDataFolder, vfsFolder } from "../../system/files/internal/vfs-folders.ts";

// A test's files are laid out as the Yore VFS is: its folder table answers
// which folders may never be shared.
const FOLDERS = { folder: vfsFolder, appDataFolder: vfsAppDataFolder };
const isReserved = (path: string): boolean => isReservedIn(path, FOLDERS);

/** One value the fake shares, and who hears it change. */
export interface TestSharingCell<T> {
  get(): T;
  /** Change it; every handler hears (next, previous). An equal value is no change. */
  set(next: T): void;
  /** Hear each change from now on; returns the way to stop. */
  on(fn: (next: T, previous: T) => void): () => void;
}

function cell<T>(initial: T): TestSharingCell<T> & { reset(value: T): void } {
  let value = initial;
  const handlers = new Set<(next: T, previous: T) => void>();
  return {
    get: () => value,
    set(next) {
      const previous = value;
      if (Object.is(previous, next)) return;
      value = next;
      for (const fn of handlers) fn(next, previous);
    },
    on(fn) {
      handlers.add(fn);
      return () => void handlers.delete(fn);
    },
    reset(next) {
      value = next;
      handlers.clear();
    },
  };
}

/** What a fresh fake shares: Ada's Desk, file sharing on, /Shared. */
const DEFAULT_NAME = "Ada's Desk";
const DEFAULT_FOLDERS: readonly string[] = ["/Shared"];

/** One fake neighbors record. */
export interface TestSharing {
  /** The computer name now. */
  name: string;
  readonly fileSharing: TestSharingCell<boolean>;
  readonly sharedFolders: TestSharingCell<readonly string[]>;
  readonly webServing: TestSharingCell<boolean>;
  readonly shellServing: TestSharingCell<boolean>;
  /** Renames the desktop to `name`, trimmed, as the program's
   *  Sharing.setComputerName does; false (and no change) when it is empty. */
  rename(name: string): boolean;
  /** Shares `path` as the program's Sharing.shareFolder does. */
  shareFolder(path: string): ShareAnswer;
  /** Stops sharing `path`. */
  unshareFolder(path: string): void;
  readonly binding: ReturnType<typeof stub<typeof Sharing>>;
  /** Back to the name it was made with, file sharing on, /Shared, no
   *  serving and no one listening (between tests). */
  reset(): void;
}

export function createTestSharing(name = DEFAULT_NAME): TestSharing {
  const fileSharing = cell(true);
  const sharedFolders = cell<readonly string[]>(DEFAULT_FOLDERS);
  const webServing = cell(false);
  const shellServing = cell(false);
  // Every member that reads or writes what the desktop shares, and
  // isReserved (which asks where the folders are), is replaced below.
  const real = defined(
    sharingBindings.find((b) => b.desc === Sharing),
    "sharingBindings.find((b) => b.desc === Sharing) must exist",
  ).impl as ReturnType<typeof stub<typeof Sharing>>["impl"];
  /** A change event over one cell, as the generated host makes it over a
   *  bus property: every change after the block is given, until the program ends. */
  const changes =
    <T, W>(c: TestSharingCell<T>, wire: (v: T) => W) =>
    (
      a: { fn: ((args: { e: { value: W; previous: W | null } }) => void) & { release(): void } },
      cx: { signal: AbortSignal },
    ) => {
      const off = c.on((next, previous) => {
        a.fn({ e: { value: wire(next), previous: nul(wire(previous)) } });
      });
      cx.signal.addEventListener(
        "abort",
        () => {
          off();
          a.fn.release();
        },
        { once: true },
      );
    };
  const same = <T>(v: T) => v;
  const list = (v: readonly string[]) => [...v];
  const state: TestSharing = {
    name,
    fileSharing,
    sharedFolders,
    webServing,
    shellServing,
    rename(next) {
      const trimmed = next.trim();
      if (!trimmed) return false;
      state.name = trimmed;
      return true;
    },
    shareFolder(path) {
      const shared = sharedPathIn(path, FOLDERS);
      if (shared === null) return isHiddenIn(path, FOLDERS) ? "hidden" : "reserved";
      if (sharedFolders.get().includes(shared)) return "duplicate";
      const overlap = overlapOf(shared, sharedFolders.get());
      if (overlap) return overlap;
      sharedFolders.set([...sharedFolders.get(), shared]);
      return "added";
    },
    unshareFolder: (path) => {
      const shared = sharedPathIn(path, FOLDERS);
      sharedFolders.set(sharedFolders.get().filter((p) => p !== shared));
    },
    reset() {
      state.name = name;
      fileSharing.reset(true);
      sharedFolders.reset(DEFAULT_FOLDERS);
      webServing.reset(false);
      shellServing.reset(false);
    },
    binding: stub(Sharing, {
      ...real,
      isReserved: ({ path }) => isReserved(path),
      computerName: () => state.name,
      setComputerName: ({ name: next }) => (state.rename(next) ? "saved" : "empty"),
      setFileSharing: ({ on }) => {
        fileSharing.set(on);
      },
      shareFolder: ({ path }) => state.shareFolder(path),
      unshareFolder: ({ path }) => {
        state.unshareFolder(path);
      },
      setWebServing: ({ on }) => {
        webServing.set(on);
      },
      setShellServing: ({ on }) => {
        shellServing.set(on);
      },
      onFileSharingChange: changes(fileSharing, same),
      onSharedFoldersChange: changes(sharedFolders, list),
      onWebServingChange: changes(webServing, same),
      onShellServingChange: changes(shellServing, same),
      props: {
        fileSharing: { get: () => fileSharing.get() },
        sharedFolders: { get: () => list(sharedFolders.get()) },
        webServing: { get: () => webServing.get() },
        shellServing: { get: () => shellServing.get() },
      },
    }),
  };
  return state;
}
