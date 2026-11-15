import { fixturePromise } from "../../../std/testing/promise.ts";
import { test, expect } from "bun:test";
import { collectExtfsSeed } from "./basilisk-extfs-seed.ts";

test("walks a synthetic tree into relative seed paths", async () => {
  const tree: Record<string, { path: string; type: string; name: string }[]> = {
    "/Home/Documents": [
      { path: "/Home/Documents/a.txt", type: "file", name: "a.txt" },
      { path: "/Home/Documents/sub", type: "folder", name: "sub" },
    ],
    "/Home/Documents/sub": [{ path: "/Home/Documents/sub/b.txt", type: "file", name: "b.txt" }],
  };
  const files: Record<string, Uint8Array> = {
    "/Home/Documents/a.txt": new TextEncoder().encode("A"),
    "/Home/Documents/sub/b.txt": new TextEncoder().encode("BB"),
  };
  const out = await collectExtfsSeed(
    "/Home/Documents",
    (p: string) => fixturePromise(() => tree[p] ?? []),
    (p: string) => fixturePromise(() => files[p] ?? null),
  );
  expect(out.map((f) => f.relPath).sort()).toEqual(["a.txt", "sub/b.txt"]);
  expect(new TextDecoder().decode(out.find((f) => f.relPath === "a.txt").bytes)).toBe("A");
});
