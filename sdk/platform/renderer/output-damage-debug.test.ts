import { afterEach, expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../storage-host.ts";
import {
  installOutputDamageDebug,
  outputDamageDebug,
  resetOutputDamageDebug,
} from "./output-damage-debug.ts";

afterEach(() => {
  resetOutputDamageDebug();
});

/** Storage whose reads throw while `failing.on` (a denied or broken store). */
function storage(values: Record<string, string>, failing: { on: boolean }): KeyValueStorage {
  return {
    get: (key) => {
      if (failing.on) throw new Error("storage denied");
      return values[key] ?? null;
    },
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [],
  };
}

test("a storage read that throws is retried at a later frame, not latched off", () => {
  const failing = { on: true };
  const unbind = bindStorageHost({
    local: storage({ "yore.skia.outputDamageVerify": "1" }, failing),
    session: storage({}, { on: false }),
    onLocalChange: () => () => {},
  });
  try {
    installOutputDamageDebug();
    expect(outputDamageDebug().verify).toBe(false);
    failing.on = false;
    installOutputDamageDebug();
    expect(outputDamageDebug().verify).toBe(true);
    // Read once it succeeds.
    failing.on = true;
    installOutputDamageDebug();
    expect(outputDamageDebug().verify).toBe(true);
  } finally {
    unbind();
  }
});
