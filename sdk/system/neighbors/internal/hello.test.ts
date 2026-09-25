import { describe, expect, test } from "bun:test";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { signHello, verifyHello } from "./hello.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";

describe("net-fs hello authentication", () => {
  test("binds the advertised machine key to the transport peer id", async () => {
    const id = generateKeypair();
    const hello = await signHello(
      {
        v: PROTOCOL_VERSION,
        hostname: "violet",
        pubkey: id.nostrPubkey,
        peerId: "transport-a",
        ts: 1234,
      },
      id.nostrPrivKey,
    );

    expect(await verifyHello(hello, "transport-a")).toEqual(hello);
    expect(await verifyHello(hello, "transport-b")).toBeNull();
  });

  test("rejects modified identity fields", async () => {
    const id = generateKeypair();
    const other = generateKeypair();
    const hello = await signHello(
      {
        v: PROTOCOL_VERSION,
        hostname: "violet",
        pubkey: id.nostrPubkey,
        peerId: "transport-a",
        ts: 1234,
      },
      id.nostrPrivKey,
    );

    expect(await verifyHello({ ...hello, hostname: "forged" }, "transport-a")).toBeNull();
    expect(await verifyHello({ ...hello, pubkey: other.nostrPubkey }, "transport-a")).toBeNull();
  });
});
