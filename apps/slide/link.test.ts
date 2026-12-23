// A stack's file links show the file in Filer and open nothing: a stack may be
// anybody's, and the file a program.

import { expect, spyOn, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import * as opener from "../../sdk/system/files/opener.ts";
import * as urls from "../../sdk/system/urls.ts";
import * as windows from "../../sdk/system/windows/state.ts";
import { executeLink } from "./link.ts";
import { createScriptSession, type ScriptVmFactory } from "./script.ts";
import type { SlideWin } from "./slide-window.ts";

test("a file link and Slide.openFile dispatch the file's file: link", async () => {
  const opened: string[] = [];
  let ran = 0;
  const spies = [
    spyOn(urls, "dispatchUrl").mockImplementation((url) => {
      opened.push(url);
      return Promise.resolve(true);
    }),
    spyOn(opener, "openEntry").mockImplementation((() => {
      ran++;
      return Promise.resolve();
    }) as never),
    spyOn(windows, "getWindowInstance").mockReturnValue({
      stack: { cards: [], current: 0 },
      goto() {},
    } as never),
  ];
  try {
    await executeLink({} as SlideWin, { kind: "file", path: "/Home/My Tool.wren" });
    const options: Parameters<ScriptVmFactory>[0][] = [];
    const session = createScriptSession({ go() {}, count: 1, current: () => 0 }, (opts) => {
      options.push(opts);
      return Promise.resolve({
        id: 1,
        interpret: () => Promise.resolve(0),
        dispose: () => Promise.resolve(),
      });
    });
    await session.run("ignored()");
    const host = required(options.at(0), "the session's VM options");
    await required(host.methods?.openFile, "openFile")("/Home/My Tool.wren");
    await session.dispose();
    expect(opened).toEqual(["file:///Home/My%20Tool.wren", "file:///Home/My%20Tool.wren"]);
    expect(ran).toBe(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
