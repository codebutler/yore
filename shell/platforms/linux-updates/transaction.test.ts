// A transaction over a program that talks as pacman does.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endingOf, lockedBy, offeredVersion } from "./daemon.ts";
import { startTransaction } from "./transaction.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yore-transaction-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function start(script: string) {
  const program = join(root, "pacman");
  writeFileSync(program, `#!/bin/sh\nPATH=/bin:$PATH\n${script}`);
  chmodSync(program, 0o755);
  const news = new Set<() => void>();
  const transaction = startTransaction({
    command: [program, root],
    output: join(root, "output"),
    caches: [join(root, "cache")],
    changed: () => {
      for (const each of news) each();
    },
  });
  /** Resolves once `ready` is so. */
  const until = (ready: () => boolean) =>
    new Promise<void>((resolve) => {
      const look = () => {
        if (!ready()) return;
        news.delete(look);
        resolve();
      };
      news.add(look);
      look();
    });
  return { transaction, until };
}

test("an answer reaches the question it is to, and only that", async () => {
  const { transaction, until } = start(`
printf ':: Remove old? [y/N] ' >&2
read answer
echo "$answer"
echo "$answer" > "$1/answered"
printf ':: Proceed with installation? [Y/n] '
read answer
echo "$answer"
[ "$answer" = y ]
`);
  await until(() => transaction.read().question?.id === 1);
  expect(transaction.read().question?.text).toBe("Remove old?");
  expect(transaction.answer(2, "y")).toBe(false);
  expect(transaction.answer(1, "yes")).toBe(false);
  expect(transaction.answer(1, "y")).toBe(true);
  // Pressed twice.
  expect(transaction.answer(1, "y")).toBe(false);
  await until(() => transaction.read().question?.id === 2);
  expect(readFileSync(join(root, "answered"), "utf8")).toBe("y\n");
  expect(transaction.answer(2, "n")).toBe(true);
  expect(await transaction.ended).toBe(1);
  expect(transaction.text()).toBe(
    ":: Remove old? [y/N] y\n:: Proceed with installation? [Y/n] n\n",
  );
  expect(transaction.answer(2, "y")).toBe(false);
});

test("stopped at a question, it hears that nobody answers", async () => {
  const { transaction, until } = start(`
printf ':: Proceed with installation? [Y/n] '
read answer || { echo; echo "error: nobody" >&2; exit 1; }
touch "$1/installed"
`);
  await until(() => transaction.read().question !== null);
  expect(transaction.cancel()).toBe("refused");
  expect(await transaction.ended).toBe(1);
  expect(existsSync(join(root, "installed"))).toBe(false);
});

test("stopped while another process of its own downloads, it goes no further", async () => {
  const { transaction, until } = start(`
trap : INT
echo ':: Retrieving packages...'
sleep 3
[ $? -le 128 ] || exit 130
touch "$1/installed"
`);
  await until(() => transaction.read().phase === "downloading");
  expect(transaction.cancel()).toBe("interrupted");
  expect(await transaction.ended).toBe(130);
  expect(existsSync(join(root, "installed"))).toBe(false);
});

test("what changes packages is not stopped", async () => {
  const { transaction, until } = start(`
echo ':: Processing package changes...'
echo 'upgrading a...'
while [ ! -e "$1/go" ]; do sleep 0.05; done
`);
  await until(() => transaction.read().phase === "installing");
  expect(transaction.cancel()).toBeNull();
  writeFileSync(join(root, "go"), "");
  expect(await transaction.ended).toBe(0);
});

test("a download is as far as its files are", async () => {
  mkdirSync(join(root, "cache", "download-x"), { recursive: true });
  writeFileSync(join(root, "cache", "a-1-1-any.pkg.tar.zst"), "12345");
  writeFileSync(join(root, "cache", "a-1-1-any.pkg.tar.zst.sig"), "1234567890");
  writeFileSync(join(root, "cache", "download-x", "b-1-1-any.pkg.tar.zst.part"), "123");
  const { transaction } = start(`
echo ':: Retrieving packages...'
echo ' a-1-1-any downloading...'
echo ' b-1-1-any downloading...'
`);
  expect(await transaction.ended).toBe(0);
  expect(transaction.downloaded()).toBe(8);
});

test("a program that is not there ends it", async () => {
  const transaction = startTransaction({
    command: [join(root, "none")],
    output: join(root, "output"),
    caches: [],
    changed: () => {},
  });
  expect(await transaction.ended).not.toBe(0);
  expect(transaction.text()).toContain("ENOENT");
});

test("a run is only called cancelled when it was, and has changed nothing", () => {
  const of = (
    status: number,
    changed: number,
    stopped: "refused" | "interrupted" | null,
    { declined = false, errors = [] as string[] } = {},
  ) => {
    const packages = ["a-1-1", "b-1-1"];
    const ended = { status, changed, packages, errors, nothingToDo: false };
    const { outcome, error } = endingOf(ended, stopped, declined);
    return error ? `${String(outcome)}: ${error}` : outcome;
  };
  expect(of(0, 2, null)).toBe("done");
  expect(of(130, 0, "interrupted")).toBe("cancelled");
  // The signal came too late to matter, or between two packages.
  expect(of(0, 2, "interrupted")).toBe("done");
  expect(of(0, 0, "interrupted")).toBe("cancelled");
  expect(of(0, 1, "interrupted")).toBe("failed: It was stopped in the middle. Update again.");
  // It went on, and broke for a reason of its own.
  expect(of(1, 0, "interrupted", { errors: ["no room"] })).toBe("failed: no room");
  expect(of(1, 1, "interrupted", { errors: ["no room"] })).toBe("failed: no room");
  // A question refused: what it says then is why it cannot go on without.
  expect(of(1, 0, "refused", { errors: ["conflicts"] })).toBe("cancelled");
  expect(of(1, 0, null, { declined: true })).toBe("cancelled");
  expect(of(1, 0, null, { declined: true, errors: ["conflicts"] })).toBe("failed: conflicts");
});

test("Yore's own version is told from those of what it needs", () => {
  expect(offeredVersion("newdep 9-1\nyore-desktop 3-1\n")).toBe("3-1");
  expect(offeredVersion("yore-desktop-extras 9-1\n")).toBeNull();
});

test("pacman's lock says whether something is installing, and is never taken away", () => {
  const database = join(root, "db");
  const lock = join(database, "db.lck");
  const processes = join(root, "proc");
  mkdirSync(database);
  mkdirSync(join(processes, "42", "fd"), { recursive: true });
  expect(lockedBy(database, processes)).toBeNull();
  writeFileSync(lock, "");
  expect(lockedBy(database, processes)).toContain("broke off");
  symlinkSync(lock, join(processes, "42", "fd", "5"));
  expect(lockedBy(database, processes)).toContain("Another program");
  expect(existsSync(lock)).toBe(true);
});
