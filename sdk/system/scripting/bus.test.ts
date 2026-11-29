import { fixturePromise } from "../../std/testing/promise.ts";
// Bus.emit from an app's program: the topics its app declares are its own
// to send (and their payload is checked); everyone else's stay refused.

import { afterEach, expect, test } from "bun:test";
import { emit, on } from "./bus.ts";
import { APPS, type AppManifest } from "../apps.ts";
import { makeProgram } from "../program/internal/program.ts";

const ID = "droplet:Bus Test";
afterEach(() => {
  delete APPS["droplet:Bus Test"];
});

test("an app's program sends its declared events; others' are refused", () => {
  APPS[ID] = {
    label: "Bus Test",
    kind: "app",
    _dynamic: true,
    module: () => fixturePromise(() => ({})),
    events: { saved: { payload: { path: "string" }, topic: "bustest.saved" } },
  } as AppManifest;
  const program = makeProgram({ title: "Bus Test", path: "", app: ID, end() {} });
  const heard: unknown[] = [];
  const sub = on("bustest.saved", (p) => heard.push(p));
  try {
    emit("bustest.saved", { path: "/a" }, { program });
    expect(heard).toEqual([{ path: "/a" }]);
    expect(() => {
      emit("bustest.saved", { path: 3 }, { program });
    }).toThrow("expected string");
    // A script that is not the app cannot forge it.
    expect(() => {
      emit("bustest.saved", { path: "/a" });
    }).toThrow("owned by the system or an app");
    const other = makeProgram({ title: "x", path: "", app: "droplet:Other", end() {} });
    expect(() => {
      emit("bustest.saved", { path: "/a" }, { program: other });
    }).toThrow("owned");
  } finally {
    sub.cancel();
  }
});
