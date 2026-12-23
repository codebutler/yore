// The widgets a host call makes belong to the program that called.

import { expect, test } from "bun:test";
import { currentWebAccess, type WebAccess } from "../../gui/internal/web-access.ts";
import { makeProgram, type ProgramSpec } from "../../system/program/internal/program.ts";
import { bindHost } from "./dispatch.ts";
import { defineService, implement, method } from "./index.ts";
import { t } from "./types.ts";

const Probe = defineService("WebProbe", {
  description: "Notes whose the call is.",
  methods: { make: method({}, t.void, "Make a widget.") },
});

test("a host call works for the program that is asked about, and for nobody else", () => {
  const during = (spec: Partial<ProgramSpec>, times = 1): (WebAccess | null)[] => {
    const seen: (WebAccess | null)[] = [];
    const { methods } = bindHost(
      [implement(Probe, { make: () => void seen.push(currentWebAccess()) })],
      { program: makeProgram({ title: "Script", path: "", end() {}, ...spec }) },
    );
    for (let i = 0; i < times; i++) void methods[`${Probe.wire}.make`]?.("{}");
    return seen;
  };
  const [first, second] = during({}, 2);
  expect(first?.granted).toBeNull();
  expect(second).toBe(first ?? null);
  expect(during({ shipped: true })).toEqual([null]);
  expect(during({ packaged: true })).toEqual([null]);
  expect(currentWebAccess()).toBeNull();
});
