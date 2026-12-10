import { expect, test } from "bun:test";
import {
  bindFlushDebugSwitch,
  flushDebugEnabled,
  noteFlush,
  noteSkippedFlush,
  skiaFlushTotals,
} from "./skia-flush-debug.ts";
import { bindTestStorage } from "../storage-test-fixture.ts";

test("a host's bound switch turns the flush watch on, and unbinding decides again", () => {
  const unbindStorage = bindTestStorage(new Map());
  try {
    let on = true;
    const unbind = bindFlushDebugSwitch(() => on);
    try {
      expect(flushDebugEnabled()).toBe(true);
      noteFlush(2, 10);
      noteSkippedFlush();
      expect(skiaFlushTotals()).toEqual({ flushes: 1, skipped: 1, ms: 2 });
      // Decided at the first flush and kept: a flush is not a switch read.
      on = false;
      expect(flushDebugEnabled()).toBe(true);
    } finally {
      unbind();
    }
    // Unbound, the storage key (absent here) decides.
    expect(flushDebugEnabled()).toBe(false);
    expect(skiaFlushTotals()).toBeNull();
  } finally {
    unbindStorage();
  }
});

test("the storage key still turns the watch on with no host switch", () => {
  const unbindStorage = bindTestStorage(new Map([["yore.skia.flushDebug", "1"]]));
  const unbind = bindFlushDebugSwitch(() => false);
  try {
    expect(flushDebugEnabled()).toBe(true);
  } finally {
    unbind();
    unbindStorage();
  }
});
