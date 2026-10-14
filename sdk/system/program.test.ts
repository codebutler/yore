import { expect, test } from "bun:test";
import { app, openFile } from "./program.ts";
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

test("app identifies an installed app without claiming ownership for an IDE run", () => {
  const installed = makeProgram({ title: "Tasks", path: "/Apps/Personal", app: "tasks", end() {} });
  const preview = makeProgram({ title: "Tasks", path: "/Home/Documents/Wrench", end() {} });
  expect(app(installed)).toBe("tasks");
  expect(app(preview)).toBeNull();
});
