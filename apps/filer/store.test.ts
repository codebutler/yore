import { expect, test } from "bun:test";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { createNav, itemCount } from "./store.ts";

test("a folder that answers late does not open over where the user went meanwhile", async () => {
  const answers = new Map<string, () => void>();
  const stat = (path: string) =>
    new Promise((resolve) => {
      answers.set(path, () => {
        resolve({ id: path, path, type: "folder" });
      });
    });
  const unbind = bindFileSystem({ stat } as unknown as Parameters<typeof bindFileSystem>[0]);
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

test("a folder that is not listed yet is not said to be empty", () => {
  expect(itemCount(null)).toBe("");
  expect(itemCount([])).toBe("0 items");
  expect(itemCount([1])).toBe("1 item");
});
