import { expect, test } from "bun:test";
import { Window } from "../gui/toolkit.ts";
import { Command } from "../gui/commands.ts";
import { bindLifecycleHost } from "../platform/lifecycle.ts";
import { RemoteDesktopSurface } from "./remote-desktop-surface.ts";
import type {
  RemoteDesktopConnection,
  RemoteDesktopDirectory,
  RemoteFrame,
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
    const surface = new RemoteDesktopSurface(new Window(), key, undefined, async () => ({
      directory,
      release: () => releases++,
    })).onStatus((text) => statuses.push(text));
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

test("the first remote frame enables Porthole's frame commands, then a control grant enables Send Key", async () => {
  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  try {
    const key = "b".repeat(64);
    const host: RemoteHost = { name: "Host", pubkey: key, peerId: "peer", lastSeen: Date.now() };
    let receiveFrame: ((frame: RemoteFrame) => void) | undefined;
    let receiveControl: ((control: boolean) => void) | undefined;
    const directory = {
      onHosts(listener: (hosts: readonly RemoteHost[]) => void) {
        listener([host]);
        return () => {};
      },
      connect(
        _host: RemoteHost,
        frame: typeof receiveFrame,
        _close: unknown,
        control: typeof receiveControl,
      ) {
        receiveFrame = frame;
        receiveControl = control;
        return Promise.resolve({ close: () => {} } as RemoteDesktopConnection);
      },
    } as unknown as RemoteDesktopDirectory;
    const owner = new Window();
    owner.isSuspended = () => false;
    const surface = new RemoteDesktopSurface(owner, key, undefined, async () => ({
      directory,
      release: () => {},
    }));
    const control = new Command("control").enabled(false);
    const sendKey = new Command("sendKey").enabled(false);
    const display = new Command("remoteDisplay").enabled(false);
    const refresh = () => {
      control.enabled(surface.hasFrame);
      sendKey.enabled(surface.controlling);
      display.enabled(surface.hasFrame);
    };
    surface.onChange(refresh);
    refresh();
    surface.connect();
    await Promise.resolve();
    expect([control.isEnabled(), sendKey.isEnabled(), display.isEnabled()]).toEqual([
      false,
      false,
      false,
    ]);
    receiveFrame?.({
      pixels: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      logicalWidth: 1,
      logicalHeight: 1,
      number: 1,
    });
    expect([control.isEnabled(), sendKey.isEnabled(), display.isEnabled()]).toEqual([
      true,
      false,
      true,
    ]);
    await Promise.resolve();
    receiveControl?.(true);
    expect([control.isEnabled(), sendKey.isEnabled(), display.isEnabled()]).toEqual([
      true,
      true,
      true,
    ]);
    surface.dispose();
  } finally {
    releaseLifecycle();
  }
});
