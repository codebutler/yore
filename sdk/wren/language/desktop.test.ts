import { expect, test } from "bun:test";
import { setScriptingTellTransport } from "../../system/scripting/internal/tell-transport.ts";
import { openWrenHelp } from "./desktop.ts";

test("Help is told which page to open, where it is a program of its own too", async () => {
  const told: unknown[] = [];
  const release = setScriptingTellTransport((...call) => {
    told.push(call.slice(0, 3));
    return Promise.resolve(null);
  });
  try {
    await openWrenHelp({ wrenClass: "Files" }, "scribe");
    await openWrenHelp(null, "scribe");
    await openWrenHelp(null);
    expect(told).toEqual([
      ["help", "open", { wrenClass: "Files" }],
      ["help", "open", { app: "scribe" }],
      ["help", "open", {}],
    ]);
  } finally {
    release();
  }
});
