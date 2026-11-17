import { browserNetwork } from "./browser-network.ts";
import { bindNetworkHost } from "./network-host.ts";
import { expect, test } from "bun:test";
import { probeWebRtcConnectivity } from "./network-probe.ts";

function refusePeerConnection(): never {
  throw new Error("host refused peer allocation");
}

test("missing WebRTC is distinguished from a failing host constructor", async () => {
  const release = bindNetworkHost(browserNetwork);
  const original = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  try {
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    expect(await probeWebRtcConnectivity([], 10)).toEqual({
      ok: false,
      unavailable: true,
      reason: "rtcpc-unavailable",
      candidates: [],
    });
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      configurable: true,
      value: refusePeerConnection,
    });
    expect(await probeWebRtcConnectivity([], 10)).toEqual({
      ok: false,
      reason: "rtcpc-construct-failed",
      candidates: [],
    });
  } finally {
    release();
    if (original) Object.defineProperty(globalThis, "RTCPeerConnection", original);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});
