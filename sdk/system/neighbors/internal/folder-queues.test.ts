import { expect, test } from "bun:test";
import { FolderQueues, FolderSilent, type Turn } from "./folder-queues.ts";

const TIMES = { silentMs: 60, storeMs: 120, stuckMs: 20, most: 2 };

/** Work that ends when it is told to. */
function held() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, end: resolve };
}
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const why = (work: Promise<unknown>) =>
  work.then(
    () => "done",
    (error: unknown) => error,
  );
let count = 0;
/** Folders of a test's own: what hangs in one test is waited for in no other. */
function folders() {
  const at = `/test-${String(++count)}`;
  return [`${at}/USB`, `${at}/Public`] as const;
}

test("the work on one folder is done in order, one piece at a time", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([usb], { times: TIMES });
  const said: string[] = [];
  const slow = queues.run(usb, async () => {
    said.push("first begins");
    await later(5);
    said.push("first ends");
    return 1;
  });
  const next = queues.later(usb, () => {
    said.push("second");
    return Promise.resolve();
  });
  expect(await slow).toBe(1);
  expect(await next).toBe(true);
  expect(said).toEqual(["first begins", "first ends", "second"]);
  expect(queues.isBusy).toBe(false);
});

test("an error of the work is the call's, and the queue goes on", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([usb], { times: TIMES });
  const full = new Error("ENOSPC");
  const call = why(queues.run(usb, () => Promise.reject(full)));
  const store = why(queues.later(usb, () => Promise.reject(full)));
  expect(await call).toBe(full);
  expect(await store).toBe(full);
  expect(await queues.run(usb, () => Promise.resolve("on"))).toBe("on");
});

test("a disk that hangs gives its own call an error, and the others go on", async () => {
  const [usb, home] = folders();
  const disk = held();
  const stuck: (readonly [string, boolean])[] = [];
  const queues = new FolderQueues([usb, home], {
    times: TIMES,
    onStuck: ([folder = ""], isStuck) => stuck.push([folder, isStuck]),
  });
  const turns: Turn[] = [];
  const hanging = why(
    queues.run(usb, async (turn) => {
      turns.push(turn);
      await disk.promise;
    }),
  );
  let isBegun = false;
  const behind = why(
    queues.run(usb, () => {
      isBegun = true;
      return Promise.resolve();
    }),
  );
  expect(await queues.run(home, () => Promise.resolve("here"))).toBe("here");
  expect(await hanging).toBeInstanceOf(FolderSilent);
  expect(await behind).toBeInstanceOf(FolderSilent);
  expect(turns.map(({ isGivenUp }) => isGivenUp)).toEqual([true]);
  expect(queues.isStuck(usb)).toBe(true);
  expect(queues.isBusy).toBe(false);

  // While it hangs: few wait, and not for long.
  const waiting = [1, 2].map(() => why(queues.run(usb, () => Promise.resolve())));
  let isLate = false;
  void Promise.race(waiting).then(() => {
    isLate = true;
  });
  expect(await why(queues.run(usb, () => Promise.resolve()))).toBeInstanceOf(FolderSilent);
  expect(isLate).toBe(false);
  for (const call of waiting) expect(await call).toBeInstanceOf(FolderSilent);

  // The server's own work waits for the disk; calls given up are not done.
  const store = queues.later(usb, () => Promise.resolve());
  disk.end();
  expect(await store).toBe(true);
  expect(isBegun).toBe(false);
  expect(queues.isStuck(usb)).toBe(false);
  expect(stuck).toEqual([
    [usb, true],
    [usb, false],
  ]);
});

test("new work waits for a given-up write that is still under way", async () => {
  const [usb] = folders();
  const disk = held();
  const queues = new FolderQueues([usb], { times: { ...TIMES, stuckMs: 5000 } });
  let file = "";
  const old = why(
    queues.run(usb, async () => {
      await disk.promise;
      file = "old";
    }),
  );
  expect(await old).toBeInstanceOf(FolderSilent);
  const save = queues.run(usb, () => {
    file = "new";
    return Promise.resolve();
  });
  await later(5);
  expect(file).toBe("");
  disk.end();
  await save;
  expect(file).toBe("new");
});

test("a folder that is slow but goes on is not given up", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([usb], { times: { ...TIMES, silentMs: 200, storeMs: 200 } });
  const parts = queues.later(usb, async (turn) => {
    for (let part = 0; part < 10; part++) {
      await later(30);
      turn.going();
    }
  });
  const call = why(queues.run(usb, () => Promise.resolve()));
  expect(await parts).toBe(true);
  expect(await call).toBe("done");
});

test("folders that lie in one another have one queue", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([`${usb}/a/b`, `${usb}/ab`, `${usb}/a`], {
    times: { ...TIMES, silentMs: 5000 },
  });
  const disk = held();
  const hanging = why(queues.run(`${usb}/a/b/file`, () => disk.promise));
  let isBegun = false;
  const outer = queues.run(`${usb}/a`, () => {
    isBegun = true;
    return Promise.resolve();
  });
  expect(await why(queues.run(`${usb}/ab`, () => Promise.resolve()))).toBe("done");
  expect(isBegun).toBe(false);
  disk.end();
  expect(await hanging).toBe("done");
  await outer;
  expect(() => queues.isStuck(`${usb}/abc`)).toThrow("not in a shared folder");
});

test("work in each folder answers which are silent, and is done there later", async () => {
  const [usb, home] = folders();
  const queues = new FolderQueues([usb, home], { times: TIMES });
  const disk = held();
  void why(queues.run(usb, () => disk.promise));
  const stored: string[] = [];
  const silent = await queues.each((holds) => {
    stored.push(...[`${usb}/letter`, `${home}/letter`].filter(holds));
    return Promise.resolve();
  });
  expect(silent).toEqual([usb]);
  expect(stored).toEqual([`${home}/letter`]);
  disk.end();
  await queues.later(usb, () => Promise.resolve());
  expect(stored).toEqual([`${home}/letter`, `${usb}/letter`]);
});

test("the end stores what healthy disks hold and says which one did not answer", async () => {
  const [usb, home] = folders();
  const queues = new FolderQueues([usb, home], { times: TIMES });
  const disk = held();
  const stored: string[] = [];
  const waiting = queues.later(usb, () => Promise.resolve());
  const ended = queues.end(async (holds, turn) => {
    for (const file of [`${usb}/1`, `${usb}/2`, `${home}/1`, `${home}/2`]) {
      if (!holds(file) || turn.isGivenUp) continue;
      if (file.startsWith(usb)) await disk.promise;
      stored.push(file);
      turn.going();
    }
  });
  expect(await why(queues.run(home, () => Promise.resolve()))).toBeInstanceOf(FolderSilent);
  expect(await ended).toEqual([usb]);
  expect(await waiting).toBe(true);
  expect(stored).toEqual([`${home}/1`, `${home}/2`]);
  expect(await queues.later(home, () => Promise.resolve())).toBe(false);

  // A server started now waits for the one write that is still under way.
  const again = new FolderQueues([usb, home], { times: { ...TIMES, stuckMs: 5000 } });
  expect(again.isStuck(usb)).toBe(true);
  expect(again.isStuck(home)).toBe(false);
  const save = again.run(usb, () => {
    stored.push("new");
    return Promise.resolve();
  });
  disk.end();
  await save;
  expect(stored).toEqual([`${home}/1`, `${home}/2`, `${usb}/1`, "new"]);
});

test("the end gives up what never began", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([usb], { times: TIMES });
  const disk = held();
  const hanging = why(queues.run(usb, () => disk.promise));
  const store = queues.later(usb, () => Promise.resolve());
  let isBegun = false;
  const silent = await queues.end(() => {
    isBegun = true;
    return Promise.resolve();
  });
  expect(silent).toEqual([usb]);
  expect(await hanging).toBeInstanceOf(FolderSilent);
  expect(await store).toBe(false);
  disk.end();
  await later(5);
  expect(isBegun).toBe(false);
});

test("the end waits for a file that a slow disk takes long to store", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([usb], { times: { ...TIMES, silentMs: 20, storeMs: 1000 } });
  const stored: string[] = [];
  // One is being stored when the end comes.
  const before = queues.later(usb, async () => {
    await later(60);
    stored.push("before");
  });
  const store = async (_holds: unknown, turn: Turn) => {
    for (const file of ["large", "small"]) {
      if (turn.isGivenUp) return;
      await later(60);
      stored.push(file);
      turn.going();
    }
  };
  const ended = queues.end(store);
  expect(queues.end(store)).toBe(ended);
  expect(await ended).toEqual([]);
  expect(await before).toBe(true);
  expect(stored).toEqual(["before", "large", "small"]);
});

test("the end comes at once when nobody waits any more", async () => {
  const [usb, home] = folders();
  const queues = new FolderQueues([usb, home], {
    times: { silentMs: 60_000, storeMs: 60_000, stuckMs: 60_000, most: 9 },
  });
  const disk = held();
  const call = why(queues.run(usb, () => disk.promise));
  const stored: string[] = [];
  const store = (holds: (path: string) => boolean) => {
    stored.push(...[usb, home].filter(holds));
    return Promise.resolve();
  };
  // Before the end is asked for: what is at rest still has its turn.
  queues.giveUp();
  expect(await call).toBeInstanceOf(FolderSilent);
  const ended = queues.end(store);
  // (Whoever asks meanwhile gets the same answer, not one that is too early.)
  expect(await queues.each(store)).toEqual([usb]);
  expect(await ended).toEqual([usb]);
  expect(stored).toEqual([home]);
  disk.end();
});

test("an error of who hears that a folder is stuck stops nothing", async () => {
  const [usb] = folders();
  const queues = new FolderQueues([usb], {
    times: TIMES,
    onStuck: () => {
      throw new Error("no window");
    },
  });
  const disk = held();
  expect(await why(queues.run(usb, () => disk.promise))).toBeInstanceOf(FolderSilent);
  disk.end();
  await later(5);
  expect(await queues.run(usb, () => Promise.resolve("on"))).toBe("on");
  expect(await why(queues.run("/elsewhere", () => Promise.resolve()))).toBeInstanceOf(Error);
});
