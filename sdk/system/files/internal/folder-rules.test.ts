import { expect, test } from "bun:test";
import { mayReplace, mustBeEmpty, type FolderFiles } from "./folder-rules.ts";

/** Folders end in "/"; a name with a dot is hidden. `folding`: case makes no
 *  difference there. */
function disk(paths: string[], folding = false): FolderFiles {
  const spelled = (path: string) => (folding ? path.toLowerCase() : path);
  return {
    stat(path) {
      const found = paths.find((each) => spelled(each.replace(/\/$/, "")) === spelled(path));
      return Promise.resolve(found ? { type: found.endsWith("/") ? "folder" : "file" } : null);
    },
    list(path, options) {
      if (path === "/unread") return Promise.reject(new Error("cannot be read"));
      const names = paths
        .filter((each) => each.startsWith(`${path}/`) && each !== `${path}/`)
        .map((each) => each.slice(path.length + 1).replace(/\/$/, ""))
        .filter((name) => !name.includes("/"));
      const shown = names.filter((name) => options?.hidden === true || !name.startsWith("."));
      return Promise.resolve(shown.map((name) => ({ name })));
    },
  };
}

const why = (work: Promise<void>) =>
  work.then(
    () => null,
    (error: unknown) => (error as { code?: string }).code ?? (error as Error).message,
  );

test("a folder is empty when nothing is in it, hidden files included", async () => {
  const files = disk(["/none/", "/one/", "/one/a", "/dot/", "/dot/.a", "/file", "/unread/"]);
  expect(await why(mustBeEmpty(files, "/none"))).toBeNull();
  expect(await why(mustBeEmpty(files, "/one"))).toBe("ENOTEMPTY");
  expect(await why(mustBeEmpty(files, "/dot"))).toBe("ENOTEMPTY");
  // Not known to be empty.
  expect(await why(mustBeEmpty(files, "/unread"))).toBe("cannot be read");
  expect(await why(mustBeEmpty(files, "/file"))).toBeNull();
  expect(await why(mustBeEmpty(files, "/gone"))).toBeNull();
});

test("what is moved takes the place of its own kind, and of an empty folder", async () => {
  const files = disk(["/f", "/g", "/d/", "/d/a", "/e/", "/full/", "/full/b"]);
  expect(await why(mayReplace(files, "/f", "/g"))).toBeNull();
  expect(await why(mayReplace(files, "/f", "/new"))).toBeNull();
  expect(await why(mayReplace(files, "/f", "/e"))).toBe("EISDIR");
  expect(await why(mayReplace(files, "/d", "/f"))).toBe("ENOTDIR");
  expect(await why(mayReplace(files, "/d", "/e"))).toBeNull();
  expect(await why(mayReplace(files, "/d", "/full"))).toBe("ENOTEMPTY");
  expect(await why(mayReplace(files, "/d", "/d"))).toBeNull();
});

test("a link to a folder goes by itself, whatever is where it leads", async () => {
  const files = disk(["/d/", "/d/a", "/link/", "/link/a", "/f"]);
  const stat = files.stat.bind(files);
  files.stat = async (path) =>
    path === "/link" ? { type: "folder", linkTarget: "/d" } : stat(path);
  expect(await why(mustBeEmpty(files, "/link"))).toBeNull();
  expect(await why(mayReplace(files, "/f", "/link"))).toBeNull();
  expect(await why(mayReplace(files, "/link", "/d"))).toBe("EISDIR");
});

test("a folder's name may be spelled another way where case makes no difference", async () => {
  const one = disk(["/x/", "/x/d/", "/x/d/a"], true);
  expect(await why(mayReplace(one, "/x/d", "/x/D"))).toBeNull();
  const two = disk(["/x/", "/x/d/", "/x/d/a", "/x/D/", "/x/D/b"]);
  expect(await why(mayReplace(two, "/x/d", "/x/D"))).toBe("ENOTEMPTY");
});
