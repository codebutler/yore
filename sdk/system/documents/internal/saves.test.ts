import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { holdsDocument, isUndecidedSave, saveQueue, type DocumentSaves } from "../saves.ts";

test("unchanged admitted markup does not rewrite source; changed snapshots save in order", async () => {
  const writes: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const owner = saveQueue(async (html) => {
    writes.push(html);
    if (html === "first") await wait;
  });
  owner.loaded(null, "<p>normalized</p>");
  await owner.save("<p>normalized</p>");
  expect(writes).toEqual([]);
  const first = owner.save("first");
  const second = owner.save("second");
  await Promise.resolve();
  await Promise.resolve();
  expect(writes).toEqual(["first"]);
  let settled = false;
  void second.then(() => {
    settled = true;
  });
  expect(settled).toBe(false);
  release();
  await first;
  await second;
  expect(writes).toEqual(["first", "second"]);
  await owner.save("second");
  expect(writes).toEqual(["first", "second"]);
});

test("failed saves retain original failure identity and can be retried", async () => {
  const failure = { code: "EROFS", cause: "test write failure" };
  let calls = 0;
  const owner = saveQueue(() => {
    return fixturePromise(() => {
      // oxlint-disable-next-line typescript/only-throw-error -- Verify original non-Error write failure identity survives retry.
      if (++calls === 1) throw failure;
    });
  });
  const first = owner.save("changed");
  expect(owner.settled()).toBe(first);
  expect(await first.catch((error: unknown) => error)).toBe(failure);
  expect(await owner.settled().catch((error: unknown) => error)).toBe(failure);
  await owner.save("changed");
  expect(calls).toBe(2);
  await owner.save("changed");
  expect(calls).toBe(2);
});

test("asynchronous editor checkpoints write in request order, not completion order", async () => {
  const writes: string[] = [];
  const owner = saveQueue((html) => {
    return fixturePromise(() => {
      writes.push(html);
    });
  });
  let resolveFirst!: (html: string) => void;
  const firstCheckpoint = new Promise<string>((resolve) => {
    resolveFirst = resolve;
  });
  const first = owner.save(firstCheckpoint);
  const second = owner.save(Promise.resolve("newer"));
  await Promise.resolve();
  await Promise.resolve();
  expect(writes).toEqual([]);
  resolveFirst("older");
  await Promise.all([first, second]);
  expect(writes).toEqual(["older", "newer"]);
  expect(owner.settled()).toBe(second);
});

test("checkpoint failure cannot write or mark bytes saved, and retains exact failure", async () => {
  const writes: string[] = [];
  const failure = { kind: "editor checkpoint failed" };
  const owner = saveQueue((html) => {
    return fixturePromise(() => {
      writes.push(html);
    });
  });
  owner.loaded(null, "original");
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Verify a raw checkpoint rejection is neither wrapped nor replaced.
  const failed = owner.save(Promise.reject(failure));
  expect(await failed.catch((error: unknown) => error)).toBe(failure);
  expect(await owner.settled().catch((error: unknown) => error)).toBe(failure);
  expect(writes).toEqual([]);
  await owner.save(Promise.resolve("original"));
  expect(writes).toEqual([]);
  await owner.save(Promise.resolve("changed"));
  expect(writes).toEqual(["changed"]);
});

test("a file that could not be read is never written over", async () => {
  const written: string[] = [];
  const told: string[] = [];
  const saves = saveQueue(
    (content) => {
      written.push(content);
      return Promise.resolve({ modifiedAt: 2, size: content.length });
    },
    {
      saved: () => told.push("saved"),
      failed: () => told.push("failed"),
      unreadable: () => told.push("unreadable"),
    },
  );
  saves.unreadable("", new Error("not a spreadsheet"));
  saves.unreadable("");
  // The empty document shown instead is nothing to save.
  await saves.save("");
  await saves.save("{}").then(
    () => told.push("wrote"),
    () => {},
  );
  expect(written).toEqual([]);
  expect(told).toEqual(["unreadable", "saved", "failed"]);
  // An older version of it was put back.
  saves.loaded({ modifiedAt: 3, size: 2 }, "{}");
  await saves.save("{1}");
  expect(written).toEqual(["{1}"]);
});

test("each save says which changes it wrote", async () => {
  let changes = 0;
  const saved: (number | undefined)[] = [];
  const disk = Promise.withResolvers<undefined>();
  const saves = saveQueue(
    async (content) => {
      await disk.promise;
      return { modifiedAt: 2, size: content.length };
    },
    {
      saving: () => ++changes,
      saved: (written) => saved.push(written),
      failed: () => {},
    },
  );
  saves.loaded({ modifiedAt: 1, size: 0 }, "");
  const first = saves.save("a");
  // The user goes on while it is written.
  changes++;
  const second = saves.save("ab");
  disk.resolve(undefined);
  await Promise.all([first, second]);
  expect(saved).toEqual([1, 2, 4]);
});

test("what a document app keeps is a JSON object, or nothing yet", () => {
  for (const body of [undefined, null, "", "  ", "{}", '{"cells":{}}'])
    expect(holdsDocument({ body })).toBe(true);
  for (const body of ["{", "[1]", "3", "null", "a,b,c", 7])
    expect(holdsDocument({ body })).toBe(false);
  // Content that did not come as text is a document not read, not a new one.
  expect(holdsDocument({ size: 0 })).toBe(true);
  expect(holdsDocument({ size: 5_000_000 })).toBe(false);
});

/** A document window over a file that other programs change too. */
function contested(answers: ("mine" | "theirs" | null | Promise<"theirs">)[]) {
  const file = { body: "start", modifiedAt: 1, size: 5 };
  const state = {
    shown: "start",
    isShared: false,
    isFull: false,
    reading: Promise.resolve(),
    reloads: 0,
    asked: 0,
    kept: [] as string[],
    open: [] as string[],
    told: [] as string[],
  };
  const put = (body: string) => {
    Object.assign(file, { body, modifiedAt: file.modifiedAt + 1, size: body.length });
    return { modifiedAt: file.modifiedAt, size: file.size };
  };
  const flush = (): Promise<void> => saves.save(state.shown);
  const saves: DocumentSaves = saveQueue(
    async (content, base, answer) => {
      await Promise.resolve();
      if (state.isFull) throw new Error("no room");
      if (answer === "theirs" || answer === "open") {
        (answer === "open" ? state.open : state.kept).push(content);
        return { modifiedAt: file.modifiedAt, size: file.size };
      }
      if (answer === "mine") state.kept.push(file.body);
      else if (base?.modifiedAt !== file.modifiedAt)
        throw Object.assign(new Error("changed"), { code: "ECHANGED" });
      return put(content);
    },
    {
      saved: () => state.told.push("saved"),
      failed: (error) => state.told.push(isUndecidedSave(error) ? "undecided" : "failed"),
    },
    () => ({
      isShared: () => state.isShared,
      // (Some apps tell of a failure themselves, and go on.)
      flush: () =>
        flush().catch((error: unknown) => {
          if (!state.isFull) throw error;
        }),
      ask: async () => {
        state.asked++;
        return (await answers.shift()) ?? null;
      },
      release: () => {
        void flush().catch(() => {});
        return Promise.resolve();
      },
      reload: async ({ ifUnedited } = {}) => {
        const shown = state.shown;
        // As Page does: what is still being written goes first.
        await saves.settled();
        await state.reading;
        if (ifUnedited && state.shown !== shown) return;
        state.reloads++;
        state.shown = file.body;
        saves.loaded(file, file.body);
      },
    }),
  );
  saves.loaded(file, file.body);
  state.told.length = 0;
  const look = () => Promise.resolve({ modifiedAt: file.modifiedAt, size: file.size });
  return { file, state, saves, flush, elsewhere: put, heard: () => saves.fileChanged(look) };
}

test("Keep Mine replaces what another program wrote, and asks once", async () => {
  const { file, state, flush, elsewhere } = contested(["mine"]);
  elsewhere("theirs");
  state.shown = "mine";
  await flush();
  state.shown = "mine, later";
  await flush();
  expect([file.body, state.asked, state.kept]).toEqual(["mine, later", 1, ["theirs"]]);
  expect(state.told).toEqual(["saved", "saved"]);
});

test("Use Theirs shows the file and keeps the window's latest text", async () => {
  const { file, state, flush, elsewhere } = contested(["theirs"]);
  elsewhere("theirs");
  state.shown = "mine";
  const first = flush();
  // Typed while the first save was on its way: never written over theirs.
  state.shown = "mine, later";
  const second = flush();
  await Promise.all([first, second]);
  expect([file.body, state.shown, state.kept]).toEqual(["theirs", "theirs", ["mine, later"]]);
  expect(state.asked).toBe(1);
  state.shown = "theirs, and mine";
  await flush();
  expect([file.body, state.asked]).toEqual(["theirs, and mine", 1]);
});

test("what the window comes to hold while it asks is kept at once", async () => {
  const answer = Promise.withResolvers<"theirs">();
  const { state, flush, elsewhere } = contested([answer.promise]);
  const turn = () => new Promise((done) => setTimeout(done, 0));
  elsewhere("theirs");
  state.shown = "mine";
  const saving = flush();
  await turn();
  expect([state.asked, state.open]).toEqual([1, []]);
  state.shown = "mine, later";
  const later = flush();
  await turn();
  expect([state.asked, state.open, state.kept]).toEqual([1, ["mine, later"], []]);
  answer.resolve("theirs");
  await Promise.all([saving, later]);
  expect([state.shown, state.kept]).toEqual(["theirs", ["mine, later"]]);
});

test("a question left open writes nothing, and only a later save asks again", async () => {
  const { file, state, flush, elsewhere } = contested([null, "mine"]);
  elsewhere("theirs");
  state.shown = "mine";
  const results = await Promise.allSettled([flush(), flush()]);
  expect(results.map((each) => each.status === "rejected" && isUndecidedSave(each.reason))).toEqual(
    [true, true],
  );
  expect([file.body, state.asked, state.kept]).toEqual(["theirs", 1, []]);
  expect(state.told).toEqual(["undecided", "undecided"]);
  await flush();
  expect([file.body, state.asked]).toEqual(["mine", 2]);
});

test("a window with nothing unsaved shows what another program wrote", async () => {
  const { file, state, flush, elsewhere, heard } = contested([]);
  await heard(); // its own file, as it knows it
  expect(state.reloads).toBe(0);
  elsewhere("theirs");
  await heard();
  await heard();
  expect([state.shown, state.reloads, state.asked, state.kept]).toEqual(["theirs", 1, 0, []]);
  state.shown = "theirs, and mine";
  await flush();
  await heard(); // what the window wrote itself
  expect([file.body, state.reloads, state.asked]).toEqual(["theirs, and mine", 1, 0]);
});

test("one with something unsaved asks, and not again for a question left open", async () => {
  const { file, state, flush, elsewhere, heard } = contested([null, "mine"]);
  elsewhere("theirs");
  state.shown = "mine";
  await heard();
  expect([state.shown, state.reloads, state.asked, file.body]).toEqual(["mine", 0, 1, "theirs"]);
  elsewhere("theirs, later");
  await heard();
  expect(state.asked).toBe(1);
  // Also when the text is again what was saved last.
  state.shown = "start";
  await flush();
  expect([file.body, state.asked, state.kept]).toEqual(["start", 2, ["theirs, later"]]);
});

test("what the user types while the file is read stays, and is asked about", async () => {
  const read = Promise.withResolvers<undefined>();
  const { file, state, flush, elsewhere, heard } = contested(["mine"]);
  state.reading = read.promise;
  elsewhere("theirs");
  const reloading = heard();
  await new Promise((done) => setTimeout(done, 0));
  state.shown = "start, and mine";
  const saving = flush();
  read.resolve(undefined);
  await Promise.all([reloading, saving]);
  expect([file.body, state.asked, state.kept]).toEqual(["start, and mine", 1, ["theirs"]]);
});

test("a shared document is never changed without asking", async () => {
  const { file, state, elsewhere, heard } = contested(["mine", "theirs"]);
  elsewhere("shown");
  await heard();
  state.isShared = true;
  elsewhere("theirs");
  await heard();
  // Keep Mine keeps what the window shows, not what it saved last.
  expect([file.body, state.shown, state.asked, state.reloads]).toEqual(["shown", "shown", 1, 1]);
  elsewhere("theirs again");
  await heard();
  expect([state.shown, state.asked, state.reloads]).toEqual(["theirs again", 2, 2]);
});

test("a window that never said what it would write replaces nothing with nothing", async () => {
  for (const picture of [undefined, "the board"])
    for (const answer of ["mine", "theirs"] as const) {
      const written: string[] = [];
      const saves = saveQueue<string>(
        (content) => {
          written.push(content);
          return Promise.resolve({ modifiedAt: 3, size: 3 });
        },
        undefined,
        () => ({
          isShared: () => true,
          flush: () => Promise.resolve(),
          ask: () => Promise.resolve(answer),
          release: () => Promise.resolve(),
          reload: () => Promise.resolve(),
        }),
        () => picture,
      );
      saves.loaded({ modifiedAt: 1, size: 1 });
      await saves.fileChanged(() => Promise.resolve({ modifiedAt: 2, size: 2 }));
      expect(written).toEqual(picture ? [picture] : []);
    }
});

test("what could not be saved is not replaced by what others wrote", async () => {
  const { state, elsewhere, heard } = contested(["theirs"]);
  elsewhere("theirs");
  state.shown = "mine";
  state.isFull = true;
  await heard();
  await heard();
  expect([state.shown, state.reloads, state.asked]).toEqual(["mine", 0, 0]);
  state.isFull = false;
  await heard();
  expect([state.shown, state.asked, state.kept]).toEqual(["theirs", 1, ["mine"]]);
});
