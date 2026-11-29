import { expect, test } from "bun:test";
import { unwrapAgentBrowserResponse } from "./agent-browser-response.ts";
import { geckoPointerSchema, geckoGuestSchema, geckoRectSchema } from "./gecko-report-schemas.mjs";

test("legacy agent-browser envelopes retain opaque result data and their four-level limit", () => {
  const result = { checks: [{ name: "native render", ok: true }], extra: { marker: 42 } };
  expect(unwrapAgentBrowserResponse(JSON.stringify({ success: true, data: { result } }))).toEqual(
    result,
  );
  expect(
    unwrapAgentBrowserResponse(
      JSON.stringify({ data: { result: { data: { result: { data: result } } } } }),
    ),
  ).toEqual({ data: result });
});

test("legacy agent-browser failure and malformed JSON remain failures", () => {
  expect(() => unwrapAgentBrowserResponse('{"success":false,"error":"worker stopped"}')).toThrow(
    "worker stopped",
  );
  expect(() => unwrapAgentBrowserResponse("{")).toThrow();
});

test("Gecko reports retain extra evidence while validating consumed fields", () => {
  const pointer = {
    version: "candidate",
    image: { url: "/candidate.iso", bytes: 64, sha256: "hash", mirror: "local" },
    minEngine: 5,
  };
  expect(geckoPointerSchema.parse(pointer)).toEqual(pointer);
  const evidence = {
    checks: [{ name: "paint", ok: false, error: { message: "native failure" } }],
    trace: [1, 2, 3],
  };
  expect(geckoGuestSchema.parse(evidence)).toEqual(evidence);
  expect(() => geckoGuestSchema.parse({ checks: [{ name: "paint", ok: "false" }] })).toThrow();
  expect(() => geckoRectSchema.parse({ x: 0, y: 0, width: 20, height: 30 })).toThrow();
});
