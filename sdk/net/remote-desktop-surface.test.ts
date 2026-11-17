import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { Window } from "../gui/toolkit.ts";
import { bindLifecycleHost } from "../platform/lifecycle.ts";
import { RemoteDesktopSurface } from "./remote-desktop-surface.ts";
import type {
  RemoteDesktopConnection,
  RemoteDesktopDirectory,
  RemoteHost,
} from "./remote-desktop.ts";

test("a disposed viewer cancels pending approval and closes a late connection", async () => {
  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  try {
    const key = "a".repeat(64);
    const host: RemoteHost = { name: "Host", pubkey: key, peerId: "peer", lastSeen: Date.now() };
    let signal: AbortSignal | undefined;
    let finish: ((connection: RemoteDesktopConnection) => void) | undefined;
    let requests = 0;
    let closes = 0;
    let releases = 0;
    const directory = {
      onHosts(listener: (hosts: readonly RemoteHost[]) => void) {
        listener([host]);
        return () => {};
      },
      connect(
        _host: RemoteHost,
        _frame: unknown,
        _close: unknown,
        _grant: unknown,
        _invite: unknown,
        pending: AbortSignal,
      ) {
        requests++;
        signal = pending;
        return new Promise<RemoteDesktopConnection>((resolve) => {
          finish = resolve;
        });
      },
    } as unknown as RemoteDesktopDirectory;
    const connection = {
      close: () => {
        closes++;
      },
    } as unknown as RemoteDesktopConnection;
    const statuses: string[] = [];
    const surface = new RemoteDesktopSurface(new Window(), key, undefined, () =>
      fixturePromise(() => ({
        directory,
        release: () => releases++,
      })),
    ).onStatus((text) => statuses.push(text));
    surface.connect();
    surface.connect();
    await Promise.resolve();
    expect(requests).toBe(1);
    expect(statuses).toEqual([
      "Waiting for this desktop to advertise on YoreNet…",
      "Looking for this desktop on YoreNet…",
      "Asking Host to share…",
    ]);
    surface.dispose();
    expect(signal?.aborted).toBe(true);
    expect(releases).toBe(1);
    finish?.(connection);
    await Promise.resolve();
    await Promise.resolve();
    expect(closes).toBe(1);
  } finally {
    releaseLifecycle();
  }
});
