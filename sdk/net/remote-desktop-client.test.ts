import { required as requireFixture } from "../std/testing/required.ts";
import { fixturePromise } from "../std/testing/promise.ts";
import { expect, mock, test } from "bun:test";
import { Window } from "../gui/toolkit.ts";
import { RecordingRenderer } from "../gui/widget-kernel.ts";
import { bindLifecycleHost } from "../platform/lifecycle.ts";
import type {
  RemoteDesktopConnection,
  RemoteDesktopDirectory,
  RemoteFrame,
  RemoteHost,
} from "./remote-desktop.ts";

async function until(condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 1000) throw new Error("remote desktop callback did not arrive");
    await Bun.sleep(1);
  }
}

test("RemoteDesktopViewer reports the first frame and a later control grant", async () => {
  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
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
      return Promise.resolve({
        close: () => {},
        releaseControl: () => {},
      } as RemoteDesktopConnection);
    },
  } as unknown as RemoteDesktopDirectory;
  await mock.module("./remote-desktop-directory.ts", () => ({
    acquireRemoteDesktopDirectory: () => fixturePromise(() => ({ directory, release: () => {} })),
  }));
  const { RemoteDesktopViewer } = await import("./remote-desktop-client.ts");
  const viewer = new RemoteDesktopViewer();
  const owner = new Window().child(viewer.widget());
  owner.isSuspended = () => false;
  const mounted = owner.mount(new RecordingRenderer(), "remote-viewer");
  const changes: Array<[boolean, boolean]> = [];
  viewer.onChange(() => changes.push([viewer.hasFrame, viewer.controlling]));
  try {
    expect(viewer.open(key)).toBe(true);
    await until(() => !!receiveFrame && !!receiveControl);
    expect([viewer.hasFrame, viewer.controlling]).toEqual([false, false]);
    requireFixture(
      receiveFrame,
      "remote-desktop-client.test.ts:65: expected receiveFrame",
    )({
      pixels: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      logicalWidth: 1,
      logicalHeight: 1,
      number: 1,
    });
    expect([viewer.hasFrame, viewer.controlling]).toEqual([true, false]);
    requireFixture(
      receiveControl,
      "remote-desktop-client.test.ts:72: expected receiveControl",
    )(true);
    expect([viewer.hasFrame, viewer.controlling]).toEqual([true, true]);
    expect(changes).toContainEqual([true, false]);
    expect(changes).toContainEqual([true, true]);
  } finally {
    mounted.dispose();
    releaseLifecycle();
    mock.restore();
  }
});
