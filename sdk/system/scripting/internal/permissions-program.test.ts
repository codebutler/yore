// checkProgramMay: the desktop's own TypeScript (an app factory's trusted
// Program) is never asked; a Wren program still is. The prompt itself is
// the dialog service, stubbed here.
import { expect, mock, test } from "bun:test";

const asked: string[] = [];
// Everything else in the module stays real (a module mock lasts the run).
const real = await import("../../dialog/internal/open-dialog.ts");
await mock.module("../../dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: (opts: { title: string }) => {
    asked.push(opts.title);
    return Promise.resolve(true);
  },
}));

const { checkProgramMay } = await import("./permissions.ts");
const { makeProgram } = await import("../../program/internal/program.ts");

test("an app factory's Program may act as the user without a prompt", async () => {
  asked.length = 0;
  const program = makeProgram({ title: "Atlas", path: "", app: "atlas", trusted: true, end() {} });
  await checkProgramMay(program, "yorelink");
  expect(asked).toEqual([]);
});

test("a Wren program is still asked", async () => {
  asked.length = 0;
  const program = makeProgram({ title: "Form1", path: "", end() {} });
  await checkProgramMay(program, "yorelink");
  expect(asked).toEqual(["Share as You"]);
});

test("a Wren program that ships with the desktop is not asked", async () => {
  asked.length = 0;
  const program = makeProgram({ title: "Cards", path: "/Apps/Personal", shipped: true, end() {} });
  await checkProgramMay(program, "yorelink");
  expect(asked).toEqual([]);
});
