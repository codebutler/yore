import { expect, test } from "bun:test";
import { mintGuestIdentity } from "./guest-identity.ts";
import { signedGuestIm, signedGuestRoomLine } from "./chat-bridge.ts";
import { checkImEnvelope, checkRoomLine } from "../../../net/chat/internal/protocol.ts";

test("guest IM and room line carry guest proofs and reject edited text", async () => {
  const guest = mintGuestIdentity("IRC guest");
  const recipient = "b".repeat(64);
  const im = await signedGuestIm(guest, recipient, { text: "hello" });
  expect((await checkImEnvelope(im, [guest.signingPubkey], recipient)).ok).toBe(true);
  expect(
    (await checkImEnvelope({ ...im, body: { text: "edited" } }, [guest.signingPubkey])).ok,
  ).toBe(false);
  const line = await signedGuestRoomLine(guest, "lobby", { text: "room hello" });
  expect((await checkRoomLine(line, "lobby")).ok).toBe(true);
  expect((await checkRoomLine({ ...line, body: { text: "edited" } }, "lobby")).ok).toBe(false);
  expect((await checkRoomLine(line, "another-room")).ok).toBe(false);
});
