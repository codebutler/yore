import { expect, test } from "bun:test";
import { isShortOfMemory } from "./memory-room.ts";

const MB = 2 ** 20;
const GROUP = "/sys/fs/cgroup/user.slice/user@1000.service/app.slice/yore-netd.service";

/** The files of a computer with 4 GB free, but for `changed`. */
const files = (changed: Record<string, string> = {}) => {
  const all: Record<string, string> = {
    "/proc/self/cgroup": `0::${GROUP.slice("/sys/fs/cgroup".length)}\n`,
    "/proc/meminfo": "MemTotal:        8000000 kB\nMemAvailable:    4000000 kB\n",
    [`${GROUP}/memory.high`]: `${String(1024 * MB)}\n`,
    [`${GROUP}/memory.max`]: `${String(1536 * MB)}\n`,
    [`${GROUP}/memory.stat`]: `anon ${String(200 * MB)}\nfile ${String(800 * MB)}\n`,
    [`${GROUP}/memory.swap.current`]: "0\n",
    ...changed,
  };
  return (path: string) => {
    const text = all[path];
    if (!text) throw new Error(`ENOENT ${path}`);
    return text;
  };
};

test("the files it has read take no room, what it holds does, in the swap too", () => {
  expect(isShortOfMemory(files())).toBe(false);
  expect(isShortOfMemory(files({ [`${GROUP}/memory.stat`]: `anon ${String(800 * MB)}\n` }))).toBe(
    true,
  );
  expect(
    isShortOfMemory(files({ [`${GROUP}/memory.swap.current`]: `${String(600 * MB)}\n` })),
  ).toBe(true);
  // What came back from it is counted once.
  expect(
    isShortOfMemory(
      files({
        [`${GROUP}/memory.stat`]: `anon ${String(400 * MB)}\nswapcached ${String(390 * MB)}\n`,
        [`${GROUP}/memory.swap.current`]: `${String(400 * MB)}\n`,
      }),
    ),
  ).toBe(false);
  // A kernel that counts no swap.
  expect(isShortOfMemory(files({ [`${GROUP}/memory.swap.current`]: "" }))).toBe(false);
});

test("without a limit of its own only the computer's memory counts", () => {
  const none = { [`${GROUP}/memory.high`]: "max\n", [`${GROUP}/memory.max`]: "max\n" };
  const full = { [`${GROUP}/memory.stat`]: `anon ${String(3000 * MB)}\n` };
  expect(isShortOfMemory(files({ ...none, ...full }))).toBe(false);
  expect(isShortOfMemory(files({ ...none, "/proc/meminfo": "MemAvailable:   90000 kB\n" }))).toBe(
    true,
  );
  expect(
    isShortOfMemory(() => {
      throw new Error("no such file");
    }),
  ).toBe(false);
});
