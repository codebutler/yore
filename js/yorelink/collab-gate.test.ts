import { expect, test } from "bun:test";
import { peerReadOnlyBanner, peerSessionEditable } from "./collab-gate.ts";

test("a peer can author only while a verified host is connected", () => {
  expect(peerSessionEditable("connected")).toBe(true);
  expect(peerSessionEditable("connecting")).toBe(false);
  expect(peerSessionEditable("disconnected")).toBe(false);
  expect(peerSessionEditable("")).toBe(false);
});

test("the read-only banner narrates connecting and disconnected, and hides once live", () => {
  expect(peerReadOnlyBanner("connecting")).toBe("Connecting to host…");
  expect(peerReadOnlyBanner("disconnected")).toBe("Host disconnected — this session is read only.");
  expect(peerReadOnlyBanner("connected")).toBeNull();
  expect(peerReadOnlyBanner("bogus")).toBe("Host disconnected — this session is read only.");
});
