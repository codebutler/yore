import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { generateKeypair } from "../../../system/identity/internal/keys.ts";
import { sign, verify, type PresencePayload } from "./protocol.ts";

test("top-level meeting fields are included in signed presence", async () => {
  const key = generateKeypair();
  const payload: PresencePayload = {
    pubkey: key.nostrPubkey,
    ecdhPubkey: key.nostrPubkey,
    screenName: "Ada",
    status: "available",
    awayMsg: "",
    profile: "",
    rooms: [],
    nowPlaying: "",
    playingGame: "",
    meetingUntil: 123456789,
    meetingLabel: "Review",
    ts: 1,
    peerId: "ada-peer",
    presenceVersion: 2,
  };
  const signature = await sign(payload, key.nostrPrivKey);
  expect(await verify(payload, signature, key.nostrPubkey)).toBe(true);
  expect(
    await verify(
      {
        ...payload,
        meetingUntil:
          requireFixture(
            payload.meetingUntil,
            "protocol-meeting.test.ts:27: expected payload.meetingUntil",
          ) + 1,
      },
      signature,
      key.nostrPubkey,
    ),
  ).toBe(false);
  expect(await verify({ ...payload, meetingLabel: "Other" }, signature, key.nostrPubkey)).toBe(
    false,
  );
});
