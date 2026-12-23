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
import { lockedBy } from "./daemon.ts";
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
  expect(transaction.cancel()).toBe(true);
  expect(await transaction.ended).toBe(1);
  expect(existsSync(join(root, "installed"))).toBe(false);
});

test("what changes packages is not stopped", async () => {
  const { transaction, until } = start(`
echo ':: Processing package changes...'
echo 'upgrading a...'
while [ ! -e "$1/go" ]; do sleep 0.05; done
`);
  await until(() => transaction.read().phase === "installing");
  expect(transaction.cancel()).toBe(false);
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
