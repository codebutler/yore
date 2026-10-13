import { expect, test } from "bun:test";
import { openFile } from "./program.ts";
import { makeProgram } from "./program/internal/program.ts";

test("openFile routes to the caller's document host and refuses unsupported programs", () => {
  const opened: string[] = [];
  const program = makeProgram({
    title: "Documents",
    path: "",
    end() {},
    openFile: (path) => opened.push(path),
  });
  openFile(program, "/Home/Documents/A.note");
  expect(opened).toEqual(["/Home/Documents/A.note"]);
  expect(() => openFile(program, "relative.note")).toThrow("absolute");
  const script = makeProgram({ title: "Script", path: "", end() {} });
  expect(() => openFile(script, "/Home/Documents/A.note")).toThrow("no document form");
});
