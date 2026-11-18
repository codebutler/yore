// A script never runs with an app's own trust (final review, finding 9): a
// trusted Program skips every permission question, so bindHost refuses one.

import { expect, test } from "bun:test";
import { makeProgram } from "../../system/program/internal/program.ts";
import { bindHost } from "./dispatch.ts";

test("bindHost refuses a trusted program and takes an ordinary one", () => {
  const trusted = makeProgram({ title: "Atlas", path: "", app: "atlas", trusted: true, end() {} });
  expect(() => bindHost([], { program: trusted })).toThrow("cannot run as a trusted program");
  const plain = makeProgram({ title: "Script", path: "", end() {} });
  expect(() => bindHost([], { program: plain })).not.toThrow();
  expect(() => bindHost([])).not.toThrow();
});
