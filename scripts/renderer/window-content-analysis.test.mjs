import { expect, test } from "bun:test";
import ts from "typescript-api";
import { fileURLToPath } from "node:url";
import { windowContentCalls } from "./window-content-analysis.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const filename = root + "js/window-content-gate-fixture.ts";
const source = `
import { Window as AppWindow } from "../sdk/gui/widgets/window.ts";
declare const win: AppWindow;
declare const maybe: AppWindow | null;
win.fill();
maybe?.bg({ token: "window" });
win["padX"](4);
const extracted = win.flexCol;
class ChildWindow extends AppWindow {}
declare const child: ChildWindow;
child.minH(0);
win.body.fill().bg({ token: "window" });
win.title("Allowed");
win.own(() => {});
class Window { fill() {} }
new Window().fill();
`;
const config = ts.readConfigFile(root + "tsconfig.json", ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const host = ts.createCompilerHost(parsed.options);
const getSourceFile = host.getSourceFile.bind(host);
host.getSourceFile = (path, languageVersion, onError, createNew) =>
  path === filename
    ? ts.createSourceFile(path, source, languageVersion, true)
    : getSourceFile(path, languageVersion, onError, createNew);
const program = ts.createProgram([filename], parsed.options, host);

test("window content gate detects aliases, optional access, brackets, extraction and subclasses", () => {
  const calls = windowContentCalls(program, (path) => path === filename);
  expect(calls.filter((call) => call.styling).map((call) => call.method)).toEqual([
    "fill",
    "bg",
    "padX",
    "flexCol",
    "minH",
  ]);
  expect(calls.filter((call) => !call.styling).map((call) => call.method)).toEqual(["own"]);
});
