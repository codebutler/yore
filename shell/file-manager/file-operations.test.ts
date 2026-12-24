import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, spyOn, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../sdk/platform/native/real-files.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { sleepingFiles } from "../../sdk/platform/sleeping-files.fixture.ts";
import * as dialogs from "../../sdk/system/dialog.ts";
import * as notices from "../../sdk/system/notify.ts";
import { bindFileSystem, boundFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { isUserWritableEntry } from "../../sdk/system/files/internal/user-write-policy.ts";
import { createRealFileSystem } from "../../sdk/system/files/internal/real-file-system.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import {
  confirmEmptyTrash,
  duplicateFile,
  failureText,
  renameFile,
  renameItem,
  showWork,
} from "./file-operations.ts";

test("Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-filer-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    const first = await files.write("/Home/Documents/one.bin", {
      type: "file",
      blob: new Blob([new Uint8Array([0, 255, 128, 3])]),
      forks: { rsrc: new Blob(["fork"]) },
    });
    const second = await files.write("/Home/Documents/two.bin", { type: "file", body: "keep" });
    await files.checkpointById(
      requiredFixtureValue(
        second.id,
        "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
      ),
      { label: "Keep history" },
    );
    const history = await files.listVersionsById(
      requiredFixtureValue(
        second.id,
        "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
      ),
    );
    expect(
      renameFile(
        requiredFixtureValue(
          first.id,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
        ),
        "two.bin",
        files,
      ),
    ).rejects.toThrow("EEXIST");
    await Promise.resolve();
    expect(
      (
        await files.readById(
          requiredFixtureValue(
            second.id,
            "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
          ),
        )
      ).body,
    ).toBe("keep");
    expect(
      await files.listVersionsById(
        requiredFixtureValue(
          second.id,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
        ),
      ),
    ).toEqual(history);
    for (const name of ["../escape", ".", "..", "", "a\0b"])
      expect(
        renameFile(
          requiredFixtureValue(
            first.id,
            "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
          ),
          name,
          files,
        ),
      ).rejects.toThrow();
    await Promise.resolve();
    await renameFile(
      requiredFixtureValue(
        first.id,
        "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
      ),
      "renamed.bin",
      files,
    );
    expect(
      await files.pathFor(
        requiredFixtureValue(
          first.id,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
        ),
      ),
    ).toBe("/Home/Documents/renamed.bin");
    await Promise.all([
      duplicateFile("/Home/Documents/renamed.bin", files),
      duplicateFile("/Home/Documents/renamed.bin", files),
    ]);
    const duplicate = await files.read("/Home/Documents/renamed copy.bin");
    expect(duplicate.id).not.toBe(first.id);
    expect(await files.stat("/Home/Documents/renamed copy (2).bin")).not.toBeNull();
    expect(new Uint8Array(await (duplicate.blob as Blob).arrayBuffer())).toEqual(
      new Uint8Array([0, 255, 128, 3]),
    );
    expect(
      await (
        requiredFixtureValue(
          duplicate.forks,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires duplicate.forks",
        ).rsrc as Blob
      ).text(),
    ).toBe("fork");
    const trash = await files.moveToTrash("/Home/Documents/renamed.bin");
    expect((await files.stat(trash))?.id).toBe(first.id);
    await files.write("/Home/Documents/renamed.bin", { type: "file", body: "new occupant" });
    const restored = await files.restoreFromTrash(trash);
    expect(restored).toBe("/Home/Documents/renamed (2).bin");
    expect((await files.stat(restored))?.id).toBe(first.id);
    expect((await files.read("/Home/Documents/renamed.bin")).body).toBe("new occupant");
    await owner.dispose();
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
      import { createNativeVfs } from ${JSON.stringify(new URL("../../sdk/system/apps/internal/native-app-vfs.ts", import.meta.url).pathname)};
      const owner = createNativeVfs({ rootDirectory: ${JSON.stringify(root)}, catalog: {} });
      try {
        await owner.init();
        const restored = await owner.read(${JSON.stringify(restored)});
        const copy = await owner.read("/Home/Documents/renamed copy.bin");
        console.log(JSON.stringify({ id: restored.id, bytes: [...new Uint8Array(await copy.blob.arrayBuffer())], fork: await copy.forks.rsrc.text() }));
      } finally { await owner.dispose(); }
    `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [exit, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ exit, error }).toEqual({ exit: 0, error: "" });
    expect(JSON.parse(output)).toEqual({ id: first.id, bytes: [0, 255, 128, 3], fork: "fork" });
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("folder duplication preserves nested bytes, forks, aliases and empty folders with new identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-folder-copy-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    await files.mkdir("/Home/Documents/Project.v1", { icon: "px-folder" });
    await files.mkdir("/Home/Documents/Project.v1/empty");
    const source = await files.write("/Home/Documents/Project.v1/é.bin", {
      type: "file",
      blob: new Blob([new Uint8Array([0, 255, 1])]),
      forks: { rsrc: new Blob(["resource"]) },
    });
    await files.write("/Home/Documents/Project.v1/link", {
      type: "alias",
      target: "/Home/Documents/Project.v1",
    });
    expect(files.copy("/", "/Home/Documents/root copy")).rejects.toThrow("itself");
    await Promise.resolve();
    await duplicateFile("/Home/Documents/Project.v1", files);
    const copied = await files.read("/Home/Documents/Project.v1 copy/é.bin");
    expect(copied.id).not.toBe(source.id);
    expect(new Uint8Array(await (copied.blob as Blob).arrayBuffer())).toEqual(
      new Uint8Array([0, 255, 1]),
    );
    expect(
      await (
        requiredFixtureValue(
          copied.forks,
          "folder duplication preserves nested bytes, forks, aliases and empty folders with new identities requires copied.forks",
        ).rsrc as Blob
      ).text(),
    ).toBe("resource");
    expect(await files.list("/Home/Documents/Project.v1 copy/empty")).toEqual([]);
    expect((await files.read("/Home/Documents/Project.v1 copy/link")).target).toBe(
      "/Home/Documents/Project.v1",
    );
    expect(
      files.copy("/Home/Documents/Project.v1", "/Home/Documents/Project.v1/sub"),
    ).rejects.toThrow("itself");
    await Promise.resolve();
    expect(
      files.copy("/Home/Documents/Project.v1", "/Home/Documents/Project.v1 copy"),
    ).rejects.toThrow("exists");
    await Promise.resolve();
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".copy-")),
    ).toBe(false);
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("a collision created during duplicate preparation survives, and the unpublished copy is removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-copy-collision-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    await files.write("/Home/Documents/a", { type: "txt", body: "source" });
    expect(
      duplicateFile("/Home/Documents/a", {
        ...files,
        async uniqueName(parent, name) {
          await files.write(`${parent}/${name}`, { type: "txt", body: "concurrent creation" });
          return name;
        },
      }),
    ).rejects.toThrow("EEXIST");
    await Promise.resolve();
    expect((await files.read("/Home/Documents/a copy")).body).toBe("concurrent creation");
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".duplicate-")),
    ).toBe(false);
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("a failed child read removes the incomplete directory without changing the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-copy-failure-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    await files.mkdir("/Home/Documents/source");
    await files.write("/Home/Documents/source/first", { type: "txt", body: "keep" });
    await files.write("/Home/Documents/source/unreadable", {
      type: "file",
      file: "invalid-file-source",
    });
    expect(files.copy("/Home/Documents/source", "/Home/Documents/copied")).rejects.toThrow();
    await Promise.resolve();
    expect(await files.stat("/Home/Documents/copied")).toBeNull();
    expect((await files.read("/Home/Documents/source/first")).body).toBe("keep");
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".copy-")),
    ).toBe(false);
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

/** A Trash with these files, and what is said of it. */
async function trashWith(names: readonly string[]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-empty-trash-")));
  const trash = join(root, "Trash");
  await mkdir(join(trash, "folder"), { recursive: true });
  for (const name of names) await writeFile(join(trash, name), name);
  await mkdir(join(root, "Documents"));
  const { ops, ...files } = sleepingFiles({
    ...bunRealFileOperations(() => Promise.resolve(null)),
    homeDirectory: () => root,
  });
  const release = bindFileSystem(
    createRealFileSystem({
      ops,
      appDataRoot: join(root, "app-data"),
      folders: { trash },
      closed: { yore: [] },
    }),
  );
  const said: string[] = [];
  const confirm = spyOn(dialogs, "confirmDialog").mockResolvedValue(true);
  const notify = spyOn(notices, "notify").mockImplementation((text) => {
    said.push(text);
    return { dismiss() {} } as ReturnType<typeof notices.notify>;
  });
  return {
    root,
    trash,
    files,
    said,
    confirm,
    end: async () => {
      confirm.mockRestore();
      notify.mockRestore();
      release();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("Empty Trash deletes all it can, and names what stayed", async () => {
  const { root, trash, files, said, end } = await trashWith([
    "a.txt",
    "asleep",
    "bad",
    "folder/b.txt",
    "z.txt",
  ]);
  try {
    await symlink("../Documents", join(trash, "link"));
    await symlink("nothing", join(trash, "nowhere"));
    files.break(join(trash, "bad"));
    files.sleep(join(trash, "asleep"));
    await confirmEmptyTrash();
    expect((await readdir(trash)).sort()).toEqual(["asleep", "bad"]);
    expect(said).toEqual(["Couldn’t delete “asleep” and “bad” from the Trash."]);
    // What a link led to is not in the Trash.
    expect(await readdir(root)).toContain("Documents");
    files.wake(join(trash, "asleep"));
    await confirmEmptyTrash();
    expect(await readdir(trash)).toEqual(["bad"]);
    expect(said.slice(1)).toEqual(["Couldn’t delete “bad” from the Trash."]);
  } finally {
    await end();
  }
});

test("a folder with something in it that does not answer stays, and holds nothing up", async () => {
  const { trash, files, said, end } = await trashWith(["folder/far", "folder/near", "z.txt"]);
  try {
    files.sleep(join(trash, "folder", "far"));
    await confirmEmptyTrash();
    expect(await readdir(trash)).toEqual(["folder"]);
    expect(said).toEqual(["Couldn’t delete “folder” from the Trash."]);
    // Nothing goes on by itself when the place is back.
    files.wake(join(trash, "folder", "far"));
    expect((await readdir(join(trash, "folder"))).sort()).toEqual(["far", "near"]);
    await confirmEmptyTrash();
    expect(await readdir(trash)).toEqual([]);
    expect(said).toHaveLength(1);
  } finally {
    await end();
  }
});

test("Empty Trash leaves what got an item's name while it asked", async () => {
  const { root, trash, files, said, confirm, end } = await trashWith([
    "a.txt",
    "asleep",
    "file",
    "same",
  ]);
  try {
    await symlink("../Documents", join(trash, "link"));
    await symlink("../later", join(trash, "waiting"));
    files.sleep(join(trash, "asleep"));
    confirm.mockImplementation(async () => {
      // What a link leads to comes and goes, and it is the same link.
      await mkdir(join(root, "later"));
      await rename(join(trash, "file"), join(trash, "moved"));
      await symlink("moved", join(trash, "file"));
      for (const name of ["a.txt", "asleep", "link"]) await rm(join(trash, name));
      await writeFile(join(trash, "a.txt"), "another");
      await writeFile(join(trash, "asleep"), "another");
      // To the same place, and another link all the same.
      await symlink("../Documents", join(trash, "link"));
      files.wake(join(trash, "asleep"));
      return true;
    });
    await confirmEmptyTrash();
    // (The renamed one is the one that was shown, by its new name.)
    expect((await readdir(trash)).sort()).toEqual(["a.txt", "asleep", "file", "link"]);
    // Nobody can tell whether the late one is the one that was shown.
    expect(said).toEqual(["Couldn’t delete “asleep” from the Trash."]);
  } finally {
    await end();
  }
});

test("a link is renamed and duplicated itself, wherever it leads", async () => {
  const { root, end } = await trashWith([]);
  const docs = join(root, "Documents");
  const leads = { live: "plan.txt", gone: "nothing" };
  try {
    await writeFile(join(docs, "plan.txt"), "plan");
    for (const [name, to] of Object.entries(leads)) await symlink(to, join(docs, name));
    const files = boundFileSystem();
    const listed = async (name: string) => {
      const entry = (await files.list(docs)).find((each) => each.name === name);
      if (!entry) throw new Error(`${name} is not listed`);
      return { ...entry, path: join(docs, name) };
    };
    // What a link leads to is known already, under its own name.
    await listed("plan.txt");
    for (const name of Object.keys(leads)) {
      const link = await listed(name);
      expect(isUserWritableEntry(link, true)).toBe(true);
      await duplicateFile(link.path);
      await renameItem(link, `${name} too`);
    }
    expect((await readdir(docs)).sort()).toEqual([
      "gone copy",
      "gone too",
      "live copy",
      "live too",
      "plan.txt",
    ]);
    for (const [name, to] of Object.entries(leads))
      for (const now of ["copy", "too"])
        expect(await readlink(join(docs, `${name} ${now}`))).toBe(to);
    expect(await readFile(join(docs, "plan.txt"), "utf8")).toBe("plan");
    // Another item that has the link's place by now keeps its name.
    const link = await listed("gone too");
    await rm(link.path);
    await writeFile(link.path, "another");
    expect(await renameItem(link, "third").catch((error: unknown) => String(error))).toContain(
      "Another item",
    );
    expect(await readFile(link.path, "utf8")).toBe("another");
  } finally {
    await end();
  }
});

describe("the window of a copy", () => {
  const sizes: Record<string, number> = { "/a": 100, "/b": 300 };
  const files = {
    stat: (path: string) => Promise.resolve({ path, size: sizes[path] }),
    list: () => Promise.resolve([]),
  };
  /** The windows shown, and what each said. */
  function windows() {
    const log: string[] = [];
    const bars: (number | null)[] = [];
    const shown = { cancel: () => {} };
    const spy = spyOn(dialogs, "progressDialog").mockImplementation((options, onCancel) => {
      log.push(options?.title ?? "", options?.message ?? "");
      options?.signal?.addEventListener("abort", () => void log.push("closed"));
      shown.cancel = () => onCancel?.();
      return {
        setMessage: (message: string) => {
          if (log.at(-1) !== message) log.push(message);
        },
        setProgress: (value: number | null) => void bars.push(value),
        close() {},
      } as unknown as dialogs.ProgressDialog;
    });
    const end = () => {
      spy.mockRestore();
    };
    return { log, bars, shown, end };
  }

  test("is there only for one that takes its time, until it is done or has failed", async () => {
    const { log, end } = windows();
    try {
      const quick = await showWork(files, ["/a"], () => Promise.resolve(1), 50);
      expect(quick).toBe(1);
      await Bun.sleep(80);
      expect(log).toEqual([]);
      const failed = showWork(
        files,
        ["/a"],
        async (work) => {
          work.begin("/a", "Moving Files");
          await Bun.sleep(60);
          throw new Error("no room");
        },
        1,
      );
      expect(await failed.catch((error: unknown) => String(error))).toContain("no room");
      expect(log).toEqual(["Moving Files", "a", "closed"]);
    } finally {
      end();
    }
  });

  test("says which file it is at, and how far all of them are", async () => {
    const { log, bars, end } = windows();
    try {
      const shown = showWork(
        files,
        ["/a", "/b"],
        async (work) => {
          work.begin("/a", "Copying Files").onProgress?.({ name: "a", done: 100 });
          await Bun.sleep(250);
          work.begin("/b", "Copying Files").onProgress?.({ name: "in b", done: 100 });
          await Bun.sleep(250);
          return "done";
        },
        1,
      );
      expect(await shown).toBe("done");
      expect(log).toEqual(["Copying Files", "a", "in b", "closed"]);
      expect(bars).toContain(0.25);
      expect(bars.at(-1)).toBe(0.5);
    } finally {
      end();
    }
  });

  test("Cancel stops the copy, which is no failure; another failure still is one", async () => {
    const { shown, end } = windows();
    /** Waits until it is told to stop, then fails with `error`, or as told. */
    const waiting = (error?: Error) =>
      showWork(
        files,
        ["/a"],
        ({ signal }) =>
          new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => {
              reject(error ?? (signal.reason as Error));
            });
          }),
        1,
      );
    try {
      const stopped = waiting();
      await Bun.sleep(30);
      shown.cancel();
      expect(await stopped).toBeNull();
      // One that could not take back what it had made says so, and is no failure.
      const left = waiting(
        new YoreError("The unfinished copy of “a” in “b” is removed later.", "ECANCELED"),
      );
      await Bun.sleep(30);
      const said = spyOn(notices, "notify").mockImplementation(
        () => ({ dismiss() {} }) as ReturnType<typeof notices.notify>,
      );
      try {
        shown.cancel();
        expect(await left).toBeNull();
        expect(said.mock.calls).toEqual([["The unfinished copy of “a” in “b” is removed later."]]);
      } finally {
        said.mockRestore();
      }
      const failed = waiting(new Error("no room"));
      await Bun.sleep(30);
      shown.cancel();
      expect(await failed.catch((error: unknown) => String(error))).toContain("no room");
    } finally {
      end();
    }
  });
});

test("the system's own errors are said in words, and others keep theirs", () => {
  const away = "EHOSTUNREACH: host is unreachable, read";
  expect(failureText(new Error(away))).toBe(
    "The other computer isn’t responding. Try again when it is back.",
  );
  expect(failureText(new Error("Choose another name."))).toBe("Choose another name.");
  expect(failureText(new Error("EXYZ: what is this"))).toBe("EXYZ: what is this");
});
