import { expect, test } from "bun:test";
import { notableParticipants, peerReadOnlyBanner, peerSessionEditable } from "./collab-gate.ts";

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

test("a host that is there and not taken for the invite's is explained", () => {
  expect(peerReadOnlyBanner("disconnected", "The host needs a newer Yore.")).toBe(
    "The host needs a newer Yore.",
  );
  expect(peerReadOnlyBanner("connected", "")).toBeNull();
});

test("a document's history names nobody unproven without saying so", () => {
  const someone = { role: "peer", isSelf: false };
  expect(
    notableParticipants([
      { ...someone, name: "Ada", pubkey: "a" },
      { ...someone, name: "Ada", unproven: "Unverified" },
      { ...someone, name: "Bob" },
    ]),
  ).toEqual([{ name: "Ada", pubkey: "a" }, { name: "Ada (Unverified)" }]);
});
