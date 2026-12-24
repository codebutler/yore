import { expect, test } from "bun:test";
import { AT_ONCE, FolderCalls, type CallTurn } from "./folder-calls.ts";
import { FolderSilent } from "./folder-queues.ts";

const TIMES = { silentMs: 60, storeMs: 240, stuckMs: 20, most: 2 };
const [USB, HOME] = ["/test/USB", "/test/Public"];

/** Work that ends when it is told to. */
function held() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, end: resolve };
}
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nothing = () => Promise.resolve();
const why = (work: Promise<unknown>) =>
  work.then(
    () => "done",
    (error: unknown) => error,
  );

test("a folder has eight places, and a disk that hangs keeps no other folder's", async () => {
  const stuck: (readonly [string, boolean])[] = [];
  const calls = new FolderCalls({
    times: TIMES,
    onStuck: (folder, isStuck) => stuck.push([folder, isStuck]),
  });
  const disk = held();
  let begun = 0;
  const hanging = Array.from({ length: AT_ONCE + 1 }, () =>
    why(
      calls.run(USB, {}, () => {
        begun++;
        return disk.promise;
      }),
    ),
  );
  expect(await calls.run(HOME, {}, () => Promise.resolve("here"))).toBe("here");
  expect(begun).toBe(AT_ONCE);
  for (const error of await Promise.all(hanging)) expect(error).toBeInstanceOf(FolderSilent);
  expect(begun).toBe(AT_ONCE);

  // While it is stuck few wait, and not for long.
  const waiting = [1, 2, 3].map(() => why(calls.run(USB, {}, nothing)));
  expect(await waiting[2]).toBeInstanceOf(FolderSilent);
  expect(await waiting[0]).toBeInstanceOf(FolderSilent);
  disk.end();
  await later(5);
  expect(await calls.run(USB, {}, () => Promise.resolve("again"))).toBe("again");
  expect(stuck).toEqual([
    [USB, true],
    [USB, false],
  ]);
});

test("what was given up begins nothing more, and nothing is changed before it has ended", async () => {
  const calls = new FolderCalls({ times: { ...TIMES, stuckMs: 5000 } });
  const disk = held();
  const said: string[] = [];
  const old = why(
    calls.run(USB, { changes: true }, async (turn) => {
      await disk.promise;
      said.push("the old one lands");
      turn.next();
      said.push("and goes on");
    }),
  );
  expect(await old).toBeInstanceOf(FolderSilent);
  const newer = calls.run(USB, { changes: true }, () => {
    said.push("the newer one");
    return nothing();
  });
  // One file can be reached through both.
  const inside = calls.run(`${USB}/Papers`, { changes: true }, nothing);
  expect(await calls.run(USB, {}, () => Promise.resolve("read"))).toBe("read");
  expect(said).toEqual([]);
  disk.end();
  await Promise.all([newer, inside]);
  expect(said).toEqual(["the old one lands", "the newer one"]);
});

test("a change that waits for another to end is refused in time, though others read on", async () => {
  const calls = new FolderCalls({ times: TIMES });
  const disk = held();
  const hanging = why(calls.run(USB, { changes: true }, () => disk.promise));
  expect(await hanging).toBeInstanceOf(FolderSilent);
  let isAnswered = false;
  const blocked = why(calls.run(USB, { changes: true }, nothing)).then((error) => {
    isAnswered = true;
    return error;
  });
  for (let i = 0; i < 100 && !isAnswered; i++) {
    await calls.run(USB, {}, nothing);
    await later(5);
  }
  expect(isAnswered).toBe(true);
  expect(await blocked).toBeInstanceOf(FolderSilent);
  disk.end();
});

test("a call that goes on is not given up, nor one that may take long", async () => {
  const calls = new FolderCalls({ times: TIMES });
  const parts = calls.run(USB, {}, async (turn) => {
    for (let i = 0; i < 4; i++) {
      await later(30);
      turn.next();
    }
    return "all";
  });
  const long = calls.run(USB, { isLong: true }, () => later(100));
  expect(await parts).toBe("all");
  expect(await why(long)).toBe("done");
});

test("what lets go of a file is done, however late", async () => {
  const calls = new FolderCalls({ times: TIMES });
  const disk = held();
  const write = why(calls.run(USB, { changes: true }, () => disk.promise));
  let isClosed = false;
  const close = why(
    calls.run(USB, { changes: true, stays: true }, (turn) => {
      turn.next();
      isClosed = true;
      return nothing();
    }),
  );
  expect(await write).toBeInstanceOf(FolderSilent);
  expect(await close).toBeInstanceOf(FolderSilent);
  expect(isClosed).toBe(false);
  disk.end();
  await later(5);
  expect(isClosed).toBe(true);
});

test("a listing takes the places that are free, and gives them back", async () => {
  const calls = new FolderCalls({ times: TIMES });
  const got: number[] = [];
  const take = async (turn: CallTurn) => {
    got.push(turn.more(AT_ONCE - 1));
    await later(5);
  };
  await Promise.all([calls.run(USB, {}, take), calls.run(USB, {}, take)]);
  await calls.run(USB, {}, take);
  // The second one had begun already, with one place of its own.
  expect(got).toEqual([AT_ONCE - 2, 0, AT_ONCE - 1]);
});
