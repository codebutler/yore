import { expect, test } from "bun:test";
import { browserPeerConnection } from "./browser-network.ts";
import { bindPeerConnectionProvider, peerConnectionClass } from "./webrtc-host.ts";

test("WebRTC transport binding retires once and preserves provider failures", () => {
  expect(peerConnectionClass).toThrow("not bound");
  const provider = () => null;
  const release = bindPeerConnectionProvider(provider);
  try {
    expect(peerConnectionClass()).toBeNull();
    expect(() => bindPeerConnectionProvider(provider)).toThrow("already bound");
  } finally {
    release();
  }
  expect(peerConnectionClass).toThrow("not bound");
  const failure = new Error("transport initialization failed");
  const releaseNext = bindPeerConnectionProvider(() => {
    throw failure;
  });
  try {
    release();
    expect(peerConnectionClass).toThrow(failure);
  } finally {
    releaseNext();
  }
  expect(peerConnectionClass).toThrow("not bound");
});

test("browser transport reads the current constructor and explicitly reports absence", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  const release = bindPeerConnectionProvider(browserPeerConnection);
  class PeerConnection {
    constructor() {
      throw new Error("reading the provider must not allocate a peer");
    }
  }
  try {
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    expect(peerConnectionClass()).toBeNull();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      configurable: true,
      value: PeerConnection,
    });
    expect(peerConnectionClass()).toBe(PeerConnection);
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    expect(peerConnectionClass()).toBeNull();
  } finally {
    release();
    if (original) Object.defineProperty(globalThis, "RTCPeerConnection", original);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});
