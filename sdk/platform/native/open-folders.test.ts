import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  holdingFolders,
  inFolderMade,
  placeOf,
  withFolder,
  withinFolders,
} from "./open-folders.ts";
import { bunRealFileOperations } from "./real-files.ts";

let root = "";
const at = (...names: string[]) => join(root, ...names);
const uses = (...places: string[]) => places.map((place) => ({ place }));
const text = (path: string) => readFile(path, "utf8");
const code = (call: Promise<unknown>) =>
  call.then(
    () => "done",
    (error: unknown) => (error as { code?: unknown }).code,
  );

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-open-folders-")));
  await mkdir(at("folder"));
  await mkdir(at("other"));
  await writeFile(at("folder", "a"), "mine");
  await writeFile(at("other", "a"), "another's");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** What another program can do at any time. */
async function exchange(): Promise<void> {
  await rename(at("folder"), at("away"));
  await symlink(at("other"), at("folder"));
}

test("what is done through a folder stays in it, whatever gets its name", async () => {
  const places = [at("folder", "a"), at("folder", "b")];
  await withinFolders(uses(...places), async ([a = "", b = ""]) => {
    await exchange();
    expect(await text(a)).toBe("mine");
    await rename(a, b);
    await writeFile(a, "new");
  });
  expect((await readdir(at("away"))).sort()).toEqual(["a", "b"]);
  expect(await text(at("away", "b"))).toBe("mine");
  expect(await readdir(at("other"))).toEqual(["a"]);
  expect(await text(at("other", "a"))).toBe("another's");
});

test("a link on the way is refused, in the last folder and before it", async () => {
  await mkdir(at("folder", "in"));
  await mkdir(at("other", "in"));
  await exchange();
  let ran = false;
  const run = () => {
    ran = true;
    return Promise.resolve();
  };
  expect(await code(withinFolders(uses(at("folder", "a")), run))).not.toBe("done");
  expect(await code(withinFolders(uses(at("folder", "in", "a")), run))).not.toBe("done");
  expect(ran).toBe(false);
});

test("an error names the item, and not the way to it", async () => {
  const failed = await withinFolders(uses(at("folder", "none")), ([path = ""]) =>
    readFile(path),
  ).then(
    () => null,
    (error: unknown) => error as Error & { path?: string },
  );
  expect(failed?.message).toContain(at("folder", "none"));
  expect(failed?.path ?? at("folder", "none")).toBe(at("folder", "none"));
});

test("folders that are missing are made one in the other, and never through a link", async () => {
  await withinFolders([{ place: at("folder", "x", "y", "z"), makes: true }], ([path = ""]) =>
    inFolderMade(path, (folder) => writeFile(join(folder, "f"), "deep")),
  );
  expect(await text(at("folder", "x", "y", "z", "f"))).toBe("deep");
  const linked = withinFolders(
    [{ place: at("folder", "l", "y"), makes: true }],
    async ([path = ""]) => {
      await symlink(at("other"), at("folder", "l"));
      await inFolderMade(path, () => Promise.resolve());
    },
  );
  expect(await code(linked)).not.toBe("done");
  expect(await readdir(at("other"))).toEqual(["a"]);
});

test("a folder that was looked at is not another one by the time it is opened", async () => {
  const was = await lstat(at("folder"));
  await exchange();
  const use = (inside: string) => readdir(inside);
  expect(await code(withFolder(at("folder"), was, use))).toBe("EBUSY");
  expect(await code(withFolder(at("other"), was, use))).toBe("EBUSY");
  expect(await withFolder(at("away"), was, use)).toEqual(["a"]);
});

test("an operation through an open folder does not follow a link that an item became", async () => {
  const ops = bunRealFileOperations(() => Promise.resolve(null), { within: withinFolders });
  const bytes = new TextEncoder().encode("changed");
  await rm(at("folder", "a"));
  await symlink(at("other", "a"), at("folder", "a"));
  await symlink(at("other"), at("folder", "in"));
  await withinFolders(
    uses(at("folder", "a"), at("folder", "in")),
    async ([a = "", inside = ""]) => {
      const calls: Record<string, () => Promise<unknown>> = {
        read: () => ops.read(a),
        readAt: () => ops.readAt(a, 0, 1),
        list: () => ops.list(inside),
        write: () => ops.write(a, bytes),
        append: () => ops.append(a, bytes),
        truncate: async () => ops.truncate?.(a, 0),
      };
      for (const [name, call] of Object.entries(calls))
        expect([name, await code(call())]).not.toEqual([name, "done"]);
      expect(await ops.hold?.(a)).toBeNull();
      // What is there is the link: that is what goes, or gets another name.
      await ops.remove(inside);
      await ops.move(a, join(dirname(a), "b"));
    },
  );
  expect(await text(at("other", "a"))).toBe("another's");
  expect((await lstat(at("folder", "b"))).isSymbolicLink()).toBe(true);
  // A path that nobody holds a folder open for leads where it leads.
  expect(new TextDecoder().decode(await ops.read(at("folder", "b")))).toBe("another's");
});

test("files are written, read and copied through an open folder as by their names", async () => {
  const ops = bunRealFileOperations(() => Promise.resolve(null), { within: withinFolders });
  await mkdir(at("folder", "in"));
  await writeFile(at("folder", "in", "c"), "deep");
  await symlink("in/c", at("folder", "link"));
  const places = [at("folder", "a"), at("folder"), at("other", "copy")];
  await withinFolders(uses(...places), async ([a = "", folder = "", copy = ""]) => {
    await ops.write(a, new TextEncoder().encode("one"));
    await ops.append(a, new TextEncoder().encode(" two"));
    await ops.truncate?.(a, 5);
    expect(new TextDecoder().decode(await ops.read(a))).toBe("one t");
    const items = await ops.list(folder);
    // It says where a link leads by the folder's own name.
    expect(items.find(({ name }) => name === "link")?.stat.link?.target).toBe(
      at("folder", "in", "c"),
    );
    await ops.copy(folder, copy);
  });
  expect((await readdir(at("other", "copy"))).sort()).toEqual(["a", "in", "link"]);
  expect(await text(at("other", "copy", "link"))).toBe("deep");
});

test("nothing is done in a folder that was missing: a link may have its name by then", async () => {
  let ran = false;
  const run = () => {
    ran = true;
    return Promise.resolve();
  };
  expect(await code(withinFolders(uses(at("folder", "none", "a")), run))).toBe("ENOENT");
  expect(await code(withinFolders(uses(at("folder", "a", "b")), run))).toBe("ENOTDIR");
  expect(ran).toBe(false);
});

test("where the system lets nobody at the folder an item goes by its name, on macOS alone", async () => {
  const place = at("folder", "a");
  const refusing = (why: string) => () =>
    Promise.reject(Object.assign(new Error(why), { code: why }));
  const run = ([path = ""]: string[]) => Promise.resolve(path);
  expect(await holdingFolders(refusing("EPERM"), true)([{ place }], run)).toBe(place);
  expect(await code(holdingFolders(refusing("EPERM"), false)([{ place }], run))).toBe("EPERM");
  for (const why of ["EACCES", "EBUSY", "ENOENT", "EIO"])
    expect(await code(holdingFolders(refusing(why), true)([{ place }], run))).toBe(why);
});

test("every folder that was opened is closed, whatever goes wrong", async () => {
  // (The runtime ends the program when it finds one that nobody has any more.)
  let [opened, closed] = [0, 0];
  const within = holdingFolders(async (path) => {
    const folder = await open(path, "r");
    const close = folder.close.bind(folder);
    opened++;
    return Object.assign(folder, {
      close: () => {
        closed++;
        return close();
      },
    });
  });
  const two = [at("folder", "a"), at("other", "a")];
  await within(uses(...two), () => Promise.resolve());
  expect(await code(within(uses(...two), () => Promise.reject(new Error("no"))))).not.toBe("done");
  expect(await code(within(uses(...two, at("none", "a")), () => Promise.resolve()))).toBe("ENOENT");
  expect([opened, closed]).toEqual([6, 6]);
});

test.skipIf(process.platform !== "linux")("people are told a folder's own name", async () => {
  expect(await placeOf(at("folder", "a"))).toBe(at("folder", "a"));
  await withFolder(at("folder"), null, async (inside) => {
    expect(await placeOf(join(inside, "a"))).toBe(at("folder", "a"));
    expect(await placeOf(inside)).toBe(at("folder"));
  });
});
