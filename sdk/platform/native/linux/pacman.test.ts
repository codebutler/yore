// The texts are pacman 7.1.0's own, recorded from a repository of made-up
// packages with its input held open.
import { expect, test } from "bun:test";
import {
  cannotResume,
  followPacman,
  readChanges,
  signatureRefused,
  wasShown,
} from "./pacman.ts";

const BEFORE = `:: Synchronizing package databases...
 yore downloading...
:: Starting full system upgrade...
resolving dependencies...
looking for conflicting packages...
:: newthing-1-1 and oldthing-1-1 are in conflict. Remove oldthing? [y/N] `;
const PLAN = `y

Packages (3) newthing-1-1  oldthing-1-1 [removal]  yore-desktop-2-1

Total Download Size:    5.74 MiB
Total Installed Size:  14.31 MiB
Net Upgrade Size:       2.86 MiB

:: Proceed with installation? [Y/n] `;

test("a question is known while pacman waits for its answer, and gone with it", () => {
  const pacman = followPacman();
  for (const char of BEFORE.slice(0, -1)) pacman.feed(char);
  expect(pacman.read().question).toBeNull();
  pacman.feed(" ");
  expect(pacman.read().question).toEqual({
    id: 1,
    text: "newthing-1-1 and oldthing-1-1 are in conflict. Remove oldthing?",
    kind: "yes-no",
    preset: "n",
  });
  pacman.feed("y\n");
  expect(pacman.read().question).toBeNull();
  pacman.feed(PLAN.slice(2));
  const { question, packages, downloadBytes } = pacman.read();
  expect(question).toEqual({
    id: 2,
    text: "Proceed with installation?",
    kind: "yes-no",
    preset: "y",
  });
  expect(packages).toEqual(["newthing-1-1", "oldthing-1-1 [removal]", "yore-desktop-2-1"]);
  expect(downloadBytes).toBe(Math.round(5.74 * 1024 ** 2));
});

test("the way of an update: what it downloads, changes and runs at the end", () => {
  const pacman = followPacman();
  pacman.feed(BEFORE + PLAN);
  pacman.feed("y\n:: Retrieving packages...\n yore-desktop-2-1-any downloading...\n");
  expect(pacman.read()).toMatchObject({
    phase: "downloading",
    downloads: ["yore-desktop-2-1-any"],
    question: null,
  });
  pacman.feed("checking keyring...\nchecking package integrity...\n");
  expect(pacman.read()).toMatchObject({ phase: "checking", step: "checking package integrity" });
  pacman.feed(
    ":: Processing package changes...\nremoving oldthing...\nupgrading yore-desktop...\n==> a script says things...\n",
  );
  expect(pacman.read()).toMatchObject({
    phase: "installing",
    changed: 2,
    step: "upgrading yore-desktop",
  });
  pacman.feed(":: Running post-transaction hooks...\n(1/1) Arming ConditionNeedsUpdate...\n");
  expect(pacman.read()).toMatchObject({
    phase: "finishing",
    step: "Arming ConditionNeedsUpdate",
    errors: [],
  });
});

test("what went wrong is kept whole, without what a second mirror made good", () => {
  const pacman = followPacman();
  pacman.feed(
    `:: Retrieving packages...
error: failed retrieving file 'a-1-1-any.pkg.tar.xz' from one.example : 404
checking keyring...
loading package files...
checking for file conflicts...
error: failed to commit transaction (conflicting files)
clash: /usr/share/clash/taken exists in filesystem
Errors occurred, no packages were upgraded.
`,
  );
  expect(pacman.read().errors).toEqual([
    "failed to commit transaction (conflicting files)",
    "clash: /usr/share/clash/taken exists in filesystem",
    "Errors occurred, no packages were upgraded.",
  ]);
});

test("an answer given is not asked for again, nor taken for what pacman says", () => {
  const pacman = followPacman();
  pacman.feed('error: yore: key "ABCD" is unknown\n:: Import PGP key ABCD? [Y/n] ');
  expect(pacman.read().question?.text).toBe("Import PGP key ABCD?");
  pacman.answered("n");
  expect(pacman.read().question).toBeNull();
  pacman.feed("n\nerror: failed to synchronize all databases\n");
  expect(pacman.read()).toMatchObject({
    question: null,
    errors: ['yore: key "ABCD" is unknown', "failed to synchronize all databases"],
  });
});

test("a question nobody answers ends in an error on its own line", () => {
  const pacman = followPacman();
  pacman.feed(BEFORE);
  pacman.feed("error: unresolvable package conflicts detected\n");
  expect(pacman.read()).toMatchObject({
    question: null,
    errors: ["unresolvable package conflicts detected"],
  });
});

test("a choice of packages is asked with the lines it chooses from", () => {
  const pacman = followPacman();
  pacman.feed(`resolving dependencies...
:: There are 2 providers available for sh-thing:
:: Repository yore
   1) one  2) two

Enter a number (default=1): `);
  expect(pacman.read().question).toEqual({
    id: 1,
    text: "There are 2 providers available for sh-thing:\nRepository yore\n1) one  2) two\nEnter a number",
    kind: "number",
    preset: "1",
  });
});

test("a plan in a table (VerbosePkgLists) says the same", () => {
  const pacman = followPacman();
  pacman.feed(`:: Replace old with t/repl? [Y/n] y
resolving dependencies...
looking for conflicting packages...

Package (4)  Old Version  New Version  Net Change  Download Size

t/foo        1-1          2-1            0.00 MiB       2.87 MiB
t/newdep                  1-1            2.86 MiB       2.87 MiB
old          1-1                        -2.86 MiB
t/repl                    1-1            2.86 MiB       2.87 MiB

Total Download Size:   8.61 MiB
Total Installed Size:  8.58 MiB
Net Upgrade Size:      2.86 MiB

:: Proceed with installation? [Y/n] `);
  const { packages, downloadBytes, question } = pacman.read();
  expect(packages).toEqual(["foo-2-1", "newdep-1-1", "old-1-1 [removal]", "repl-1-1"]);
  expect(downloadBytes).toBe(Math.round(8.61 * 1024 ** 2));
  expect(question?.text).toBe("Proceed with installation?");

  const back = followPacman();
  back.feed(`loading packages...
warning: foo-1-1 is up to date -- reinstalling

Package (1)  Old Version  New Version  Net Change

foo          1-1          1-1            0.00 MiB

Total Installed Size:  2.86 MiB
`);
  expect(back.read().packages).toEqual(["foo-1-1"]);
});

test("nothing to do is no failure", () => {
  const pacman = followPacman();
  pacman.feed(":: Starting full system upgrade...\n there is nothing to do\n");
  expect(pacman.read()).toMatchObject({ nothingToDo: true, errors: [] });
});

test("what an update changes: new packages, and the versions they replace", () => {
  expect(
    readChanges(
      "warning: something\nyore-desktop 2-1 3005976\nnewdep 1-1 3005972\n",
      "yore-desktop 1-1 -> 2-1\nheld 1-1 -> 2-1 [ignored]\n",
    ),
  ).toEqual([
    { name: "newdep", version: "1-1", from: null, size: 3005972 },
    { name: "yore-desktop", version: "2-1", from: "1-1", size: 3005976 },
  ]);
});

test("only what the user was shown goes on without asking", () => {
  const shown = [
    { name: "a", version: "2-1", from: "1-1", size: 1 },
    { name: "b", version: "1-1", from: null, size: 1 },
  ];
  expect(wasShown(["a-2-1", "b-1-1"], shown)).toBe(true);
  expect(wasShown(["a-2-1"], shown)).toBe(true);
  expect(wasShown(["a-3-1", "b-1-1"], shown)).toBe(false);
  expect(wasShown(["a-2-1", "old-1-1 [removal]"], shown)).toBe(false);
  expect(wasShown([], shown)).toBe(false);
});

test("a signature that is not taken is told from a server that cannot be reached", () => {
  const all =
    "\nfailed to synchronize all databases (invalid or corrupted database (PGP signature))";
  for (const refused of [
    `yore: key "8314F0E7902C627065D6EEA2B23EEF03BD96E899" is unknown\nkeyring is not writable`,
    `error: yore: signature from "Test Key <test@example.invalid>" is unknown trust`,
    `yore: signature from "Test Key <test@example.invalid>" is invalid`,
  ]) {
    expect(signatureRefused(refused + all, "yore")).toBe(true);
    expect(signatureRefused(refused + all, "core")).toBe(false);
  }
  const from = "failed retrieving file 'yore.db.sig' from yore.computer : ";
  expect(signatureRefused(`${from}The requested URL returned error: 404`, "yore")).toBe(true);
  expect(signatureRefused(`${from}Could not resolve host: yore.computer`)).toBe(false);
});

test("a download no server goes on with is told from one that broke off", () => {
  const from = "error: failed retrieving file 'yore-desktop-1-1-any.pkg.tar.zst' from one.example : ";
  const name = "yore-desktop-1-1-any.pkg.tar.zst";
  const ranges = "HTTP server does not seem to support byte ranges. Cannot resume.";
  expect(cannotResume(`${from}${ranges}\n${from}${ranges}\n`)).toEqual([name]);
  expect(cannotResume(`${from}The requested URL returned error: 416\n`)).toEqual([name]);
  expect(cannotResume(`${from}Connection timed out\n`)).toEqual([]);
  expect(cannotResume(`failed retrieving file '../a.pkg.tar.zst' from x : ${ranges}`)).toEqual([]);
});
