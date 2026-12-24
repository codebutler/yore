import { promiseFrom } from "../../std/promise.ts";
import { required } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExternalDropFile, HeldFileDrop } from "../renderer/file-transfer-contract.ts";
import { createExternalFileDrop, readDroppedFile } from "./external-file-drop.ts";

const mimeOf = () => "application/octet-stream";

/** A place where files are let go, and what takes them there. */
const onTarget =
  (
    accept: (x: number, y: number) => ((files: readonly ExternalDropFile[]) => boolean) | null,
    dropPaths: HeldFileDrop["dropPaths"] = () => false,
  ) =>
  (x: number, y: number): HeldFileDrop => ({
    isThere: () => true,
    dropPaths,
    accept: () => accept(x, y),
  });

test("host files preserve names and exact empty/binary bytes; directory trees preserve hierarchy and reject symbolic links", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-file-drop-"));
  try {
    for (const [name, bytes] of [
      ["é.bin", new Uint8Array([0, 255, 17])],
      ["empty.txt", new Uint8Array()],
    ] as const) {
      const path = join(directory, name);
      await writeFile(path, bytes);
      const file = await readDroppedFile(path, mimeOf);
      expect(file.name).toBe(name);
      expect("bytes" in file && file.bytes).toEqual(bytes);
    }
    await mkdir(join(directory, "空"));
    const tree = await readDroppedFile(directory, mimeOf);
    expect("children" in tree && tree.children.map((child) => child.name).sort()).toEqual(
      ["empty.txt", "é.bin", "空"].sort(),
    );
    expect("children" in tree && tree.children.find((child) => child.name === "空")).toEqual({
      name: "空",
      children: [],
    });
    await symlink(directory, join(directory, "cycle"));
    {
      expect(readDroppedFile(directory, mimeOf)).rejects.toThrow("Symbolic links");
      await Promise.resolve();
    }
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("retirement invalidates delivery and waits for every in-flight host read", async () => {
  let finish!: (value: Awaited<ReturnType<typeof readDroppedFile>>) => void;
  let delivered = false;
  let stopped = false;
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: onTarget(() => () => {
      delivered = true;
      return true;
    }),
    cancel() {},
    read: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    onError: (error) => {
      throw error;
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 12, 13, "/host/a");
  drop.event(16, 12, 13, "");
  const disposal = drop.dispose().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  finish({ name: "a", mime: "text/plain", bytes: new Uint8Array([7]) });
  await disposal;
  expect(stopped).toBe(true);
  expect(delivered).toBe(false);
});

test("a failed batch reports its original failure and never delivers a partial batch", async () => {
  let observed: unknown = "not reported";
  let reported!: () => void;
  const report = new Promise<void>((resolve) => {
    reported = resolve;
  });
  let delivered = false;
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: onTarget(() => () => {
      delivered = true;
      return true;
    }),
    cancel() {},
    read(path) {
      return promiseFrom(() => {
        // oxlint-disable-next-line typescript/only-throw-error -- the failure-identity oracle deliberately throws undefined
        if (path === "bad") throw undefined;
        return { name: path, mime: "text/plain", bytes: new Uint8Array() };
      });
    },
    onError(error) {
      observed = error;
      reported();
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 12, 13, "good");
  drop.event(15, 12, 13, "bad");
  drop.event(16, 12, 13, "");
  await report;
  expect(observed).toBeUndefined();
  expect(delivered).toBe(false);
  await drop.dispose();
});

test("a throwing leave callback cannot abandon an in-flight read during retirement", async () => {
  let finish!: (file: Awaited<ReturnType<typeof readDroppedFile>>) => void;
  let retiring = false;
  let settled = false;
  const failure = new Error("leave failed");
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: onTarget(() => () => {
      throw new Error("retired delivery");
    }),
    cancel() {
      if (retiring) throw failure;
    },
    read: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    onError(error) {
      throw error;
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 0, 0, "file");
  drop.event(16, 0, 0, "");
  retiring = true;
  const stopped = drop.dispose().catch((error: unknown) => {
    settled = true;
    return error;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  finish({ name: "file", mime: "application/octet-stream", bytes: new Uint8Array() });
  expect(await stopped).toBe(failure);
});

function promiseDrop(
  read?: (path: string) => Promise<Awaited<ReturnType<typeof readDroppedFile>>>,
) {
  const log: string[] = [];
  const delivered: string[][] = [];
  const errors: unknown[] = [];
  let accepting = true;
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: onTarget((x, y) => {
      log.push(`accept ${String(x)},${String(y)}`);
      return accepting
        ? (files) => {
            delivered.push(files.map((file) => file.name));
            return true;
          }
        : null;
    }),
    cancel: () => log.push("cancel"),
    read:
      read ??
      ((path) => promiseFrom(() => ({ name: path, mime: "text/plain", bytes: new Uint8Array() }))),
    remove: (root) => {
      return promiseFrom(() => {
        log.push(`remove ${root}`);
      });
    },
    onError: (error) => errors.push(error),
  });
  return {
    drop,
    log,
    delivered,
    errors,
    refuse: () => (accepting = false),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a promise drop captures its target when dropped and delivers the materialized files, then removes them", async () => {
  const t = promiseDrop();
  t.drop.event(13, 5, 6, "");
  t.drop.event(14, 5, 6, "");
  t.drop.event(26, 40, 50, "", 1);
  expect(t.log).toEqual(["cancel", "accept 40,50"]);
  t.drop.event(27, 0, 0, JSON.stringify({ root: "/t/r", paths: ["/t/r/0/a", "/t/r/1/b"] }), 1);
  await settle();
  expect(t.delivered).toEqual([["/t/r/0/a", "/t/r/1/b"]]);
  expect(t.log.at(-1)).toBe("remove /t/r");
  expect(t.errors).toEqual([]);
  await t.drop.dispose();
});

test("a failed promise is an error for the whole drop: nothing is delivered, the target is released and the files removed", async () => {
  const t = promiseDrop();
  t.drop.event(26, 1, 2, "", 7);
  t.drop.event(27, 0, 0, JSON.stringify({ root: "/t/f", error: "Mail could not write" }), 7);
  await settle();
  expect(t.delivered).toEqual([]);
  expect(String(t.errors[0])).toContain("Mail could not write");
  expect(t.log).toEqual(["accept 1,2", "cancel", "remove /t/f"]);
  await t.drop.dispose();
});

test("a later drag invalidates a promise still materializing; its files are still removed", async () => {
  const t = promiseDrop();
  t.drop.event(26, 1, 2, "", 3);
  t.drop.event(13, 0, 0, "");
  t.drop.event(27, 0, 0, JSON.stringify({ root: "/t/s", paths: ["/t/s/0/a"] }), 3);
  await settle();
  expect(t.delivered).toEqual([]);
  expect(t.log.at(-1)).toBe("remove /t/s");
  await t.drop.dispose();
});

test("a promise dropped where nothing accepts files is read by nobody and removed", async () => {
  let reads = 0;
  const t = promiseDrop((path) => {
    return promiseFrom(() => {
      reads++;
      return { name: path, mime: "text/plain", bytes: new Uint8Array() };
    });
  });
  t.refuse();
  t.drop.event(26, 1, 2, "", 4);
  t.drop.event(27, 0, 0, JSON.stringify({ root: "/t/n", paths: ["/t/n/0/a"] }), 4);
  await settle();
  expect(reads).toBe(0);
  expect(t.delivered).toEqual([]);
  expect(t.log.at(-1)).toBe("remove /t/n");
  await t.drop.dispose();
});

test("an unreadable materialized promise fails the drop like a path read failure, and is removed", async () => {
  const t = promiseDrop((path) => {
    return promiseFrom(() => {
      throw new Error(`gone ${path}`);
    });
  });
  t.drop.event(26, 1, 2, "", 5);
  t.drop.event(27, 0, 0, JSON.stringify({ root: "/t/u", paths: ["/t/u/0/a"] }), 5);
  await settle();
  expect(t.delivered).toEqual([]);
  expect(String(t.errors[0])).toContain("gone /t/u/0/a");
  expect(t.log.at(-1)).toBe("remove /t/u");
  await t.drop.dispose();
});

test("retirement waits for a promise's reads and its removal", async () => {
  let finish!: (file: Awaited<ReturnType<typeof readDroppedFile>>) => void;
  const t = promiseDrop(() => new Promise((resolve) => (finish = resolve)));
  t.drop.event(26, 1, 2, "", 6);
  t.drop.event(27, 0, 0, JSON.stringify({ root: "/t/w", paths: ["/t/w/0/a"] }), 6);
  let stopped = false;
  const disposal = t.drop.dispose().then(() => (stopped = true));
  await settle();
  expect(stopped).toBe(false);
  finish({ name: "a", mime: "text/plain", bytes: new Uint8Array() });
  await disposal;
  expect(t.delivered).toEqual([]);
  expect(t.log.at(-1)).toBe("remove /t/w");
});

test("dropped names read as typed: a decomposed (NFD) name from a macOS file URL arrives precomposed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-file-drop-nfd-"));
  try {
    const decomposed = "e\u0301t\u00e9.txt".normalize("NFD");
    await mkdir(join(directory, "cafe\u0301"));
    await writeFile(join(directory, "cafe\u0301", decomposed), new Uint8Array([1]));
    const file = await readDroppedFile(join(directory, "cafe\u0301", decomposed), mimeOf);
    expect(file.name).toBe("\u00e9t\u00e9.txt");
    const tree = await readDroppedFile(join(directory, "cafe\u0301"), mimeOf);
    expect(tree.name).toBe("caf\u00e9");
    expect(
      "children" in tree &&
        required(tree.children[0], "scripts/native/external-file-drop.test.ts:262").name,
    ).toBe("\u00e9t\u00e9.txt");
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("a drop no target takes hands its paths to the host, unread", () => {
  const unclaimed: (readonly string[])[] = [];
  // Nothing under the drop takes files.
  const drop = createExternalFileDrop({
    over: () => false,
    hold: onTarget(() => null),
    cancel() {},
    mimeOf,
    read: () => Promise.reject(new Error("an unclaimed drop is not read")),
    onError(error) {
      throw error;
    },
    unclaimed(paths) {
      unclaimed.push(paths);
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 0, 0, "/Users/someone/a.txt");
  drop.event(15, 0, 0, "/Users/someone/b.md");
  drop.event(16, 10, 10, "");
  expect(unclaimed).toEqual([["/Users/someone/a.txt", "/Users/someone/b.md"]]);
  // A drop that leaves with nothing dropped hands over nothing.
  drop.event(13, 0, 0, "");
  drop.event(16, 10, 10, "");
  expect(unclaimed).toHaveLength(1);
  return drop.dispose();
});

test("a drag that only left leaves nothing marked, though a drop before it waits", () => {
  let marked = "";
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => Boolean((marked = "over")),
    hold: () => {
      marked = "held";
      return { isThere: () => true, dropPaths: () => true, accept: () => null };
    },
    cancel: () => void (marked = ""),
    byPath: true,
    onError: (error) => {
      throw error;
    },
  });
  drop.event(43, 1, 2, "", 0, 1);
  expect(marked).toBe("held");
  drop.event(13, 0, 0, "");
  drop.event(14, 5, 6, "");
  expect(marked).toBe("over");
  drop.event(16, 5, 6, "");
  expect(marked).toBe("");
  return drop.dispose();
});

test("a drop whose files never came is said, and takes nothing", () => {
  const said: string[] = [];
  let left = 0;
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: onTarget(() => {
      throw new Error("nothing to accept");
    }),
    cancel: () => void left++,
    onError: (error) => said.push((error as Error).message),
  });
  drop.event(13, 0, 0, "");
  drop.event(14, 1, 2, "");
  drop.event(16, 1, 2, "late");
  expect(said).toEqual(["The other program did not answer. Try again."]);
  expect(left).toBe(2);
  return drop.dispose();
});

test("where files are the machine's own, a drop is offered by path before anything is read", async () => {
  const offered: string[] = [];
  const read: string[] = [];
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: onTarget(
      () => () => true,
      (paths, copy) => {
        offered.push(`${paths.join()} ${copy ? "copy" : "move"}`);
        return !copy;
      },
    ),
    byPath: true,
    cancel() {},
    read: (path) => {
      read.push(path);
      return Promise.resolve({ name: path, mime: "text/plain", bytes: new Uint8Array() });
    },
    onError: (error) => {
      throw error;
    },
  });
  for (const own of [1, 0]) {
    drop.event(13, 0, 0, "");
    drop.event(15, 1, 2, "/a");
    drop.event(15, 1, 2, "/b");
    drop.event(16, 1, 2, "", own);
  }
  await drop.dispose();
  expect(offered).toEqual(["/a,/b move", "/a,/b copy"]);
  expect(read).toEqual(["/a", "/b"]);
});

test("files that are known later go to what they were let go on, and to nothing if it changed", async () => {
  // Under the pointer, and what is still there.
  let under = "docs";
  const there = new Set(["docs", "music", "films"]);
  const got: string[] = [];
  const said: string[] = [];
  const drop = createExternalFileDrop({
    mimeOf,
    over: () => true,
    hold: () => {
      const name = under;
      if (!name) throw new Error("nothing to hold");
      return {
        isThere: () => there.has(name),
        dropPaths: (paths, copy) => {
          got.push(`${name} ${paths.join()} ${copy ? "copy" : "move"}`);
          return true;
        },
        accept: () => null,
      };
    },
    byPath: true,
    cancel() {},
    onError: (error) => said.push((error as Error).message),
  });
  const letGo = (number: number) => {
    drop.event(43, 1, 2, "", 0, number);
  };
  const come = (path: string, number = 0) => {
    drop.event(15, 1, 2, path);
    drop.event(16, 1, 2, "", 1, number);
  };
  // Two are on their way, and something else is under the pointer by then. The
  // later one is known first.
  letGo(1);
  under = "music";
  letGo(2);
  under = "films";
  come("/b", 2);
  come("/a", 1);
  expect(got).toEqual(["music /b move", "docs /a move"]);
  // One that nothing had to wait for goes to what is there.
  come("/c");
  expect(got.pop()).toBe("films /c move");
  letGo(3);
  there.delete("films");
  come("/d", 3);
  expect(got).toHaveLength(2);
  expect(said).toEqual(["What you dropped them on changed. Try again."]);
  // Nothing came of it: nothing to say.
  letGo(4);
  drop.event(16, 1, 2, "", 0, 4);
  expect(said).toHaveLength(1);
  // What it was let go on could not be told: it goes nowhere, and the next one
  // where it was let go.
  under = "";
  expect(() => {
    letGo(5);
  }).toThrow("nothing to hold");
  under = "docs";
  letGo(6);
  come("/x", 5);
  expect(said).toHaveLength(2);
  come("/y", 6);
  expect(got.pop()).toBe("docs /y move");
  // The window is closed meanwhile.
  letGo(7);
  const [told, closed] = [drop.hold(1, 2), drop.dispose()];
  come("/e", 7);
  told(["/e"], true);
  await closed;
  expect(got).toHaveLength(2);
});
