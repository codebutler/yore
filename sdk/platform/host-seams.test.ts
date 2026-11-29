import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  bindLifecycleHost,
  isPageHidden,
  onBrowserOffline,
  onUnhandledRejection,
} from "./lifecycle.ts";
import { bindNetworkHost } from "./network-host.ts";
import { networkStatus, onNetworkChange } from "./system-info.ts";
import { probeWebRtcConnectivity } from "./network-probe.ts";
import { createNativeNetwork } from "./native/network.ts";

test("lifecycle and network observations require explicit hosts and preserve rejection values", async () => {
  expect(() => isPageHidden()).toThrow("not bound");
  expect(() => onUnhandledRejection(() => {})).toThrow("not bound");
  expect(() => onBrowserOffline(() => {})).toThrow("not bound");
  expect(() => onNetworkChange(() => {})).toThrow("not bound");
  expect(() => probeWebRtcConnectivity([], 1)).toThrow("not bound");
  let rejected: ((reason: unknown) => void) | null = null;
  const release = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: (fn) => {
      rejected = fn;
      return () => {
        rejected = null;
      };
    },
  });
  const releaseNetwork = bindNetworkHost(createNativeNetwork(() => true));
  try {
    let reason: unknown;
    const stop = onUnhandledRejection((value) => {
      reason = value;
    });
    const failure = new Error("native rejection");
    requireFixture(rejected, "host-seams.test.ts:38: expected rejected")(failure);
    expect(reason).toBe(failure);
    stop();
    expect(rejected).toBeNull();
    expect(networkStatus().online).toBe(true);
    const stopOffline = onBrowserOffline(() => {
      throw new Error("spurious offline");
    });
    const stopNetwork = onNetworkChange(() => {
      throw new Error("spurious network change");
    });
    expect(await probeWebRtcConnectivity([], 1)).toEqual({
      ok: false,
      unavailable: true,
      reason: "native-webrtc-unavailable",
      candidates: [],
    });
    stopOffline();
    stopNetwork();
  } finally {
    releaseNetwork();
    release();
  }
});
