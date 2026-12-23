// A connection that says which certificate it was shown is believed only with
// one its description names; "none" is no certificate, never a silent yes.
import { expect, test } from "bun:test";
import { connectionPrints, watchedPeerConnection } from "./connection-prints.ts";

const SDP = "a=fingerprint:SHA-256 AA:BB\r\n";

/** What a connection whose host answers `shown` is worth. */
async function worth(shown: string | null): Promise<unknown> {
  class Native {
    localDescription = { sdp: SDP };
    remoteDescription: { sdp?: string } | null = null;
    shownCertificate = () => shown;
  }
  Object.assign(Native.prototype, {
    setLocalDescription: () => Promise.resolve(),
    setRemoteDescription(this: Native, description: { sdp: string }) {
      this.remoteDescription = description;
      return Promise.resolve();
    },
  });
  const connection = new (watchedPeerConnection(Native as unknown as typeof RTCPeerConnection))();
  await connection.setLocalDescription();
  await connection.setRemoteDescription({ type: "answer", sdp: SDP });
  return connectionPrints(connection);
}

test("the certificate a native connection was shown has to be a described one", async () => {
  expect(await worth("sha-256 aabb")).toEqual({ own: ["sha-256 aabb"], theirs: ["sha-256 aabb"] });
  expect(await worth("sha-256 aacc")).toBeNull();
  expect(await worth(null)).toBeNull();
});
