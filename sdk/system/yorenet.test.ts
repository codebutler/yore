import { expect, test } from "bun:test";
import { ensureOnline, networkState } from "./yorenet.ts";

test("unsupported WebRTC rejects all connection waiters and leaves the network offline", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  try {
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    const [first, follower] = await Promise.allSettled([ensureOnline(), ensureOnline()]);
    expect(first.status).toBe("rejected");
    expect(follower.status).toBe("rejected");
    if (first.status !== "rejected" || follower.status !== "rejected")
      throw new Error("Unavailable network accepted a connection");
    expect(first.reason).toBe(follower.reason);
    expect(first.reason).toMatchObject({
      code: "webrtc-unavailable",
      message: "YoreNet is not supported by this host yet.",
    });
    expect(networkState.get()).toBe("offline");
    await expect(ensureOnline()).rejects.toMatchObject({ code: "webrtc-unavailable" });
    expect(networkState.get()).toBe("offline");
  } finally {
    if (original) Object.defineProperty(globalThis, "RTCPeerConnection", original);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});
