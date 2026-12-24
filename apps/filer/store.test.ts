import { expect, test } from "bun:test";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { createNav, itemCount, pathLabel } from "./store.ts";

const TRASH = "/home/a/.local/share/Trash/files";
const folder = () => TRASH;

test("a folder that answers late does not open over where the user went meanwhile", async () => {
  const answers = new Map<string, () => void>();
  const stat = (path: string) =>
    path === TRASH
      ? Promise.resolve(null)
      : new Promise((resolve) => {
          answers.set(path, () => {
            resolve({ id: path, path, type: "folder" });
          });
        });
  const unbind = bindFileSystem({ stat, folder } as unknown as Parameters<
    typeof bindFileSystem
  >[0]);
  const opened: string[] = [];
  const nav = createNav("/", "/", { onNavigate: (path) => void opened.push(path) });
  try {
    const slow = nav.navigate("/dead");
    const next = nav.navigate("/near");
    answers.get("/near")?.();
    await next;
    answers.get("/dead")?.();
    await slow;
    expect(opened).toEqual(["/near"]);
    expect(nav.currentPath()).toBe("/near");
  } finally {
    unbind();
  }
});

test("a folder that takes its time to answer is said to be opening, and Back is a move too", async () => {
  const pending = Promise.withResolvers<unknown>();
  const back = Promise.withResolvers<string>();
  const unbind = bindFileSystem({
    stat: (path: string) =>
      path === "/dead" ? pending.promise : Promise.resolve({ id: path, path, type: "folder" }),
    pathFor: () => back.promise,
    folder,
  } as unknown as Parameters<typeof bindFileSystem>[0]);
  const opened: string[] = [];
  const waits: (string | null)[] = [];
  const nav = createNav("/", "/", {
    onNavigate: (path) => void opened.push(path),
    onWait: (path) => void waits.push(path),
  });
  try {
    const slow = nav.navigate("/dead");
    await Bun.sleep(1200);
    expect(waits).toEqual(["/dead"]);
    pending.resolve({ id: "/dead", path: "/dead", type: "folder" });
    await slow;
    expect(waits).toEqual(["/dead", null]);
    // They go back, and somewhere else before that has answered.
    const going = nav.goBack();
    await nav.navigate("/near");
    back.resolve("/");
    await going;
    expect(opened).toEqual(["/dead", "/near"]);
    expect(nav.currentPath()).toBe("/near");
  } finally {
    unbind();
  }
});

test("a link to the Trash shows the Trash itself, by its name", async () => {
  const unbind = bindFileSystem({
    // A link has the id of what it leads to.
    stat: (path: string) =>
      Promise.resolve({ id: path === "/bin" ? TRASH : path, path, type: "folder" }),
    pathFor: (id: string) => Promise.resolve(id === TRASH ? "/bin" : id),
    folder,
  } as unknown as Parameters<typeof bindFileSystem>[0]);
  try {
    const opened: string[] = [];
    const nav = createNav("/", "/", { onNavigate: (path) => void opened.push(path) });
    await nav.navigate("/bin");
    await nav.navigate("/docs");
    await nav.goBack();
    expect(opened).toEqual([TRASH, "/docs", TRASH]);
    expect(opened.map(pathLabel)).toEqual(["Trash", "docs", "Trash"]);
  } finally {
    unbind();
  }
});

test("a folder that is not listed yet is not said to be empty", () => {
  expect(itemCount(null)).toBe("");
  expect(itemCount([])).toBe("0 items");
  expect(itemCount([1])).toBe("1 item");
});
