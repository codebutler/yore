// The mode takes the whole desktop's pointer and keys, so it must always give
// them back.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { Surface } from "../../sdk/gui/toolkit.ts";
import { desktopInputGrab } from "../../sdk/platform/desktop-input-grab.ts";
import { bindDesktopProbe } from "../../sdk/platform/desktop-probe.ts";
import { faultFromError, type BrowserFault } from "../../sdk/platform/lifecycle.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { crashScreenReport, installCrashScreen } from "../bsod.ts";
import { startDesignNotes, stopDesignNotes } from "./mode.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let releases: (() => void)[];
let fault: ((fault: BrowserFault) => void) | null;

beforeEach(() => {
  host = recordingWindowEnvironment(1024, 720);
  fault = null;
  releases = [
    bindTestStorage(new Map()),
    installDesktopEnvironment(host.environment),
    bindDesktopProbe({ at: () => null }),
    installCrashScreen({
      onFault(fn) {
        fault = fn;
        return () => {};
      },
      onUnhandled: () => () => {},
      restart() {},
    }),
  ];
});

afterEach(() => {
  stopDesignNotes();
  for (const release of releases.reverse()) release();
  host.environment.dispose();
});

test("stopping gives the pointer back, and the mode can start again", () => {
  startDesignNotes();
  expect(desktopInputGrab()).not.toBeNull();
  stopDesignNotes();
  expect(desktopInputGrab()).toBeNull();
  startDesignNotes();
  expect(desktopInputGrab()).not.toBeNull();
});

test("a start that fails keeps nothing", () => {
  const open = spyOn(Surface.prototype, "open").mockImplementation(() => {
    throw new Error("no room");
  });
  try {
    expect(() => {
      startDesignNotes();
    }).toThrow("no room");
  } finally {
    open.mockRestore();
  }
  expect(desktopInputGrab()).toBeNull();
  startDesignNotes();
  expect(desktopInputGrab()).not.toBeNull();
});

test("a stop that fails still gives the pointer back", () => {
  startDesignNotes();
  const close = spyOn(Surface.prototype, "close").mockImplementation(() => {
    throw new Error("stuck");
  });
  try {
    expect(() => {
      stopDesignNotes();
    }).toThrow("stuck");
  } finally {
    close.mockRestore();
  }
  expect(desktopInputGrab()).toBeNull();
});

test("the mode leaves when the crash screen comes, and does not start over it", () => {
  startDesignNotes();
  required(fault, "the fault source")(faultFromError(new Error("broken")));
  expect(crashScreenReport()?.message).toBe("broken");
  expect(desktopInputGrab()).toBeNull();
  startDesignNotes();
  expect(desktopInputGrab()).toBeNull();
});
