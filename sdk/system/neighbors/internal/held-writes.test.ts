import { describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { besideName, HeldFile, HeldWrites, type HeldNotice } from "./held-writes.ts";

const TIMES = { quietMs: 40, latestMs: 120, retryMs: 40, sameSaveMs: 60_000 };
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await pause(5);
  }
}

interface Open {
  readonly name: string;
  text: string;
  readonly held: HeldFile;
}

/** One user's file, and a server that holds what is written to it. */
function setup(
  old = "",
  options: { keeps?: boolean; isOlder?: boolean; times?: Partial<typeof TIMES> } = {},
) {
  const disk = { file: old, beside: null as string | null, kept: [] as string[], stores: 0 };
  const user = { hasChanged: false };
  const problem = { now: null as Error | null, removing: null as Error | null };
  const notices: HeldNotice[] = [];
  let queue = Promise.resolve();
  const check = () => {
    if (problem.now) throw problem.now;
  };
  const writes = new HeldWrites<Open>(
    {
      later: (_open, work) => (queue = queue.then(work)),
      store: async (open) => {
        await Promise.resolve();
        check();
        disk.stores++;
        disk.file = open.text;
      },
      storeBeside: async (open) => {
        await Promise.resolve();
        // (Made first, then written.)
        disk.beside ??= "";
        check();
        disk.beside = open.text;
        return "Letter (incomplete).txt";
      },
      removeBeside: async () => {
        await Promise.resolve();
        if (problem.removing) throw problem.removing;
        disk.beside = null;
      },
      keepOld: async () => {
        await Promise.resolve();
        if (options.keeps === false) return false;
        disk.kept.push(disk.file);
        return true;
      },
      isUsers: async () => {
        await Promise.resolve();
        return user.hasChanged;
      },
      size: (open) => open.text.length,
      copy: (open) => new Blob([open.text]),
      replace: (open, bytes) => {
        open.text = new TextDecoder().decode(bytes);
      },
      about: (open) => ({ id: open.name, name: open.name }),
      isFull: (error) => error instanceof Error && error.message === "full",
      warn: () => {},
      tell: (notice) => notices.push(notice),
    },
    { ...TIMES, ...options.times },
  );
  const open: Open = {
    name: "Letter.txt",
    text: old,
    held: new HeldFile(old.length > 0, options.isOlder),
  };
  const write = async (text: string) => {
    await writes.mayTake(open, open.text.length, open.text.length + text.length);
    open.text += text;
    writes.wrote(open);
  };
  /** Writes over its first bytes. */
  const over = async (text: string) => {
    await writes.mayTake(open, 0, open.text.length);
    open.text = text + open.text.slice(text.length);
    writes.wrote(open);
  };
  /** Begins to write it anew. */
  const anew = async () => {
    await writes.mayTake(open, 0, 0);
    empty();
  };
  const empty = () => {
    const was = open.text.length;
    open.text = "";
    writes.resized(open, was, 0);
  };
  const quiet = () => until(() => !open.held.writing);
  /** Does `work` in the server's turn, as each call of the other computer. */
  const inTurn = (work: () => Promise<void>) => (queue = queue.then(work));
  return { disk, user, problem, notices, writes, open, write, over, anew, empty, quiet, inTurn };
}

describe("a file that stays open", () => {
  test("is stored once its writing pauses, and lies there without a notice", async () => {
    const t = setup();
    await t.write("Dear ");
    await t.write("Ada");
    expect(t.disk.stores).toBe(0);
    await t.quiet();
    expect(t.disk).toMatchObject({ file: "Dear Ada", stores: 1 });
    expect(t.open.held.writing).toBe(false);
    await t.writes.end(t.open, false);
    t.writes.tellCutShort();
    expect(t.disk.stores).toBe(1);
    expect(t.notices).toEqual([]);
  });

  test("is stored while it is written without a pause", async () => {
    const t = setup("", { times: { quietMs: 80 } });
    for (let i = 0; i < 12; i++) {
      await pause(20);
      await t.write("x");
    }
    expect(t.disk.stores).toBeGreaterThan(0);
    expect(t.open.held.writing).toBe(true);
    await t.writes.end(t.open, true);
    expect(t.disk.file).toBe("x".repeat(12));
  });

  test("is still being written when a write waited in front of the clock's store", async () => {
    const t = setup("", { times: { quietMs: 60, latestMs: 10_000 } });
    await t.write("one");
    // Another file's store takes long. The clock runs out meanwhile, and its
    // store stands behind the second write.
    const wasWriting: boolean[] = [];
    void t.inTurn(() => pause(120));
    void t.inTurn(() => t.write(" two"));
    await pause(90);
    await t.inTurn(async () => {
      await Promise.resolve();
      wasWriting.push(t.open.held.writing);
    });
    expect(t.disk).toMatchObject({ file: "one two", stores: 1 });
    expect(wasWriting).toEqual([true]);
    await t.quiet();
  });

  test("keeps the old contents once for each burst of writes", async () => {
    const t = setup("first");
    t.empty();
    await t.write("sec");
    await t.write("ond");
    await t.quiet();
    await t.anew();
    await t.write("third");
    await t.quiet();
    expect(t.disk.file).toBe("third");
    expect(t.disk.kept).toEqual(["first", "second"]);
  });

  test("keeps no half of a save that pauses and then writes its header", async () => {
    for (const isOlder of [false, true]) {
      const t = setup("first", { isOlder });
      await t.anew();
      await t.write("....second");
      await t.quiet();
      await t.over("head");
      await t.quiet();
      expect(t.disk.file).toBe("headsecond");
      await t.writes.end(t.open, true);
      expect(new Set(t.disk.kept)).toEqual(new Set(["first"]));
    }
  });

  test("takes writing over it for a new save when much time has gone by", async () => {
    for (const isOlder of [false, true]) {
      const t = setup("first", { isOlder, times: { sameSaveMs: 30 } });
      await t.anew();
      await t.write("morning");
      await t.quiet();
      await pause(50);
      await t.over("evening");
      await t.quiet();
      expect(t.disk.file).toBe("evening");
      expect(new Set(t.disk.kept)).toEqual(new Set(["first", "morning"]));
    }
  });
});

describe("a connection that ends", () => {
  test("stores what was written, and says that it may be incomplete", async () => {
    const t = setup("old");
    t.empty();
    await t.write("half");
    await t.writes.end(t.open, false);
    t.writes.tellCutShort();
    t.writes.tellCutShort();
    expect(t.disk).toMatchObject({ file: "half", kept: ["old"], beside: null });
    expect(t.notices).toEqual([
      { title: "Unfinished File", text: "“Letter.txt” may be incomplete." },
    ]);
  });

  test("leaves a file alone that was only emptied", async () => {
    const t = setup("old");
    t.empty();
    await pause(TIMES.latestMs + TIMES.quietMs);
    expect(t.disk).toMatchObject({ file: "old", stores: 0 });
    await t.writes.end(t.open, false);
    t.writes.tellCutShort();
    expect(t.disk).toMatchObject({ file: "old", stores: 0 });
    expect(t.notices).toEqual([]);
  });

  test("still counts as being written after the clock stored a part of it", async () => {
    const t = setup("", { times: { quietMs: 10_000, latestMs: 20 } });
    await t.write("half");
    await until(() => t.disk.file === "half");
    await t.writes.end(t.open, false);
    t.writes.tellCutShort();
    expect(t.notices).toHaveLength(1);
  });
});

describe("where old contents can't be kept", () => {
  test("the new ones go beside them until the file is closed", async () => {
    const t = setup("old", { keeps: false });
    t.empty();
    await t.write("new");
    await t.quiet();
    expect(t.disk).toMatchObject({ file: "old", beside: "new" });
    // Nothing was written since; the close still has to bring it home.
    await t.writes.end(t.open, true);
    expect(t.disk).toMatchObject({ file: "new", beside: null });
  });

  test("one that could not be written is cleared away at the close", async () => {
    const t = setup("old", { keeps: false });
    t.problem.now = new Error("full");
    await t.write(" and new");
    await until(() => t.notices.length > 0);
    expect(t.disk).toMatchObject({ file: "old", beside: "" });
    t.problem.now = null;
    await t.writes.end(t.open, true);
    expect(t.disk).toMatchObject({ file: "old and new", beside: null });
  });

  test("one that can't be removed is no failure of the save", async () => {
    const t = setup("old", { keeps: false });
    t.empty();
    await t.write("new");
    await t.quiet();
    t.problem.removing = new Error("no permission");
    await t.writes.end(t.open, true);
    expect(t.disk).toMatchObject({ file: "new", beside: "new" });
    expect(t.notices).toEqual([]);
  });

  test("they stay beside them when the connection ends", async () => {
    const t = setup("old", { keeps: false });
    t.empty();
    await t.write("half");
    await t.writes.end(t.open, false);
    expect(t.disk).toMatchObject({ file: "old", beside: "half" });
  });

  test("they are spoken of, though their writing had paused", async () => {
    const t = setup("old", { keeps: false });
    t.empty();
    await t.write("new");
    await t.quiet();
    await t.writes.end(t.open, false);
    t.writes.tellCutShort();
    expect(t.disk).toMatchObject({ file: "old", beside: "new" });
    expect(t.notices).toHaveLength(1);
  });

  test("the name says so, and is free", async () => {
    const taken = new Set(["Letter (incomplete).txt"]);
    const name = (of: string) => besideName(of, (it) => Promise.resolve(taken.has(it)));
    expect(await name("Letter.txt")).toBe("Letter (incomplete 2).txt");
    expect(await name("Read Me")).toBe("Read Me (incomplete)");
    expect(await name(".profile")).toBe(".profile (incomplete)");
  });
});

describe("a file that can't be stored", () => {
  test("refuses the next write, tells the user once, and is stored when there is room", async () => {
    const t = setup();
    await t.write("one");
    t.problem.now = new Error("full");
    await until(() => t.notices.length > 0);
    expect(t.notices).toEqual([
      { title: "Storage Full", text: "“Letter.txt” was not saved. Delete files to make room." },
    ]);
    let refusal: unknown = null;
    await t.write("two").catch((error: unknown) => (refusal = error));
    expect(refusal).toBe(t.problem.now);
    t.problem.now = null;
    await until(() => t.disk.file === "one");
    await t.write("two");
    await t.writes.end(t.open, true);
    expect(t.disk.file).toBe("onetwo");
    expect(t.notices).toHaveLength(1);
  });

  test("tells the user once, also when its close fails too", async () => {
    const t = setup();
    await t.write("one");
    t.problem.now = new Error("full");
    await until(() => t.notices.length > 0);
    await t.writes.end(t.open, true).catch(() => {});
    expect(t.notices).toHaveLength(1);
  });

  test("fails its close, and the user is told", async () => {
    const t = setup();
    await t.write("one");
    t.problem.now = new Error("no permission");
    let failure: unknown = null;
    await t.writes.end(t.open, true).catch((error: unknown) => (failure = error));
    expect(failure).toBe(t.problem.now);
    expect(t.notices).toEqual([
      { title: "Not Saved", text: "“Letter.txt” was not saved. Save it again on the machine." },
    ]);
  });
});

describe("an older file that is saved to again", () => {
  const HALF = "x".repeat(6 * 1024 * 1024);

  test("stays as it was until the writing pauses", async () => {
    const t = setup("yesterday", { isOlder: true, times: { quietMs: 500, latestMs: 60 } });
    await t.anew();
    for (let i = 0; i < 10; i++) {
      await t.write("x");
      await pause(20);
    }
    expect(t.disk.beside).not.toBeNull();
    expect(t.disk.file).toBe("yesterday");
    await t.quiet();
    expect(t.disk).toMatchObject({ file: "x".repeat(10), beside: null });
    expect(t.disk.kept).toContain("yesterday");
    await t.writes.end(t.open, true);
    expect(t.notices).toEqual([]);
  });

  test("stays as it was when the machine goes off in the middle", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write("tod");
    await t.writes.end(t.open, false);
    t.writes.tellCutShort();
    expect(t.disk).toMatchObject({ file: "yesterday", beside: "tod" });
    expect(t.notices).toHaveLength(1);
  });

  test("is whole again when the save gets too long, also after a pause", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write(HALF);
    await t.quiet();
    expect(t.disk.file).toBe(HALF);
    await rejects(t.write(HALF), /ENOSPC/);
    expect(t.disk).toMatchObject({ file: "yesterday", beside: null });
    await rejects(t.write("x"), /ENOSPC/);
    await rejects(t.writes.end(t.open, true), /ENOSPC/);
    expect(t.disk).toMatchObject({ file: "yesterday", beside: null });
    expect(t.notices).toEqual([
      { title: "File Too Large", text: "“Letter.txt” was not saved. Save it under a new name." },
    ]);
  });

  test("is whole again also when the save had gone back to its header", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write(HALF);
    await t.quiet();
    await t.over("head");
    await rejects(t.write(HALF), /ENOSPC/);
    expect(t.disk).toMatchObject({ file: "yesterday", beside: null });
  });

  test("goes back to the save before, not to the first one", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write("morning");
    await t.quiet();
    await t.anew();
    await t.write(HALF);
    await t.quiet();
    await rejects(t.write(HALF), /ENOSPC/);
    expect(t.disk.file).toBe("morning");
  });

  test("puts the old contents back at the close when it could not before", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write(HALF);
    await t.quiet();
    t.problem.now = new Error("busy");
    await rejects(t.write(HALF), /ENOSPC/);
    t.problem.now = null;
    await rejects(t.writes.end(t.open, true), /ENOSPC/);
    expect(t.disk.file).toBe("yesterday");
  });

  test("is the user's once the user changes it: the close fails, the bytes are beside it", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write("today");
    t.user.hasChanged = true;
    t.disk.file = "mine";
    await rejects(t.writes.end(t.open, true), /EACCES/);
    expect(t.disk).toMatchObject({ file: "mine", beside: "today" });
    expect(t.notices).toEqual([
      {
        title: "File Changed Here",
        text: "What the machine saved is in “Letter (incomplete).txt”.",
      },
    ]);
  });

  test("and so does the next write, and what is beside it stays at the close", async () => {
    const t = setup("yesterday", { isOlder: true });
    await t.anew();
    await t.write("today");
    t.user.hasChanged = true;
    t.disk.file = "mine";
    await until(() => t.open.held.over !== null);
    await rejects(t.write(" and more"), /EACCES/);
    await rejects(t.writes.end(t.open, true), /EACCES/);
    expect(t.disk).toMatchObject({ file: "mine", beside: "today" });
    expect(t.notices).toHaveLength(1);
  });
});
