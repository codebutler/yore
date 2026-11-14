import { expect, test } from "bun:test";
import { bindNetworkHost } from "../platform/network-host.ts";
import { browserNetwork } from "../platform/browser-network.ts";
import { disconnect, ensureOnline, networkState } from "./yorenet.ts";

test("unsupported WebRTC rejects all connection waiters and leaves the network offline", async () => {
  const release = bindNetworkHost(browserNetwork);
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
    {
      expect(ensureOnline()).rejects.toMatchObject({ code: "webrtc-unavailable" });
      await Promise.resolve();
    }
    expect(networkState.get()).toBe("offline");
  } finally {
    release();
    if (original) Object.defineProperty(globalThis, "RTCPeerConnection", original);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});

test("disconnect waits for an in-flight WebRTC probe before the host is released", async () => {
  let finishProbe!: (result: { ok: boolean; reason: string; candidates: string[] }) => void;
  const probe = new Promise<{ ok: boolean; reason: string; candidates: string[] }>((resolve) => {
    finishProbe = resolve;
  });
  const release = bindNetworkHost({
    read: () => ({ online: true, effectiveType: null, downlink: null, rtt: null }),
    subscribe: () => () => {},
    peerConnection: () => null,
    probe: () => probe,
  });
  try {
    const connecting = ensureOnline().then(
      () => null,
      (error: unknown) => error,
    );
    let stopped = false;
    const stopping = disconnect().then(() => {
      stopped = true;
    });
    await Bun.sleep(0);
    expect(stopped).toBe(false);
    finishProbe({ ok: true, reason: "reachable", candidates: [] });
    await stopping;
    expect(await connecting).toMatchObject({ code: "cancelled" });
    expect(networkState.get()).toBe("offline");
  } finally {
    finishProbe({ ok: true, reason: "reachable", candidates: [] });
    release();
  }
});
