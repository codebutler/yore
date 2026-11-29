import { promiseFrom } from "../../sdk/std/promise.ts";
import { expect, test } from "bun:test";
import { bindIdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import { openIdentityTransfer } from "../../sdk/system/identity/internal/identity-transfer.ts";
import { generateKeypair } from "../../sdk/system/identity/internal/keys.ts";
import { saveBrowserIdentityTransfer } from "./export-browser-identity.ts";

test("browser identity export opens the picker first and writes only encrypted bytes", async () => {
  const keys = generateKeypair();
  const events: string[] = [];
  let saved = "";
  const host = globalThis as typeof globalThis & { showSaveFilePicker?: unknown };
  const previous = host.showSaveFilePicker;
  host.showSaveFilePicker = () => {
    return promiseFrom(() => {
      events.push("picker");
      return {
        createWritable() {
          return promiseFrom(() => {
            events.push("writable");
            return {
              write(text: string) {
                return promiseFrom(() => {
                  events.push("write");
                  saved = text;
                });
              },
              close() {
                return promiseFrom(() => {
                  events.push("close");
                });
              },
              abort() {
                return promiseFrom(() => {
                  events.push("abort");
                });
              },
            };
          });
        },
      };
    });
  };
  const release = bindIdentityPersistence({
    getIdentity() {
      return promiseFrom(() => {
        events.push("identity");
        return { ...keys, screenName: "Ada" };
      });
    },
    setIdentity() {
      return promiseFrom(() => {
        throw new Error("export must not change identity");
      });
    },
    readNeighborIdentity() {
      return promiseFrom(() => {
        events.push("neighbors");
        return null;
      });
    },
    writeNeighborIdentity() {
      return promiseFrom(() => {
        throw new Error("export must not change neighbors");
      });
    },
  });
  try {
    await saveBrowserIdentityTransfer("a unique long export passphrase");
    expect(events).toEqual(["picker", "writable", "identity", "neighbors", "write", "close"]);
    expect(saved).not.toContain(keys.nostrPubkey);
    expect(
      (await openIdentityTransfer(saved, "a unique long export passphrase")).identity.nostrPubkey,
    ).toBe(keys.nostrPubkey);
  } finally {
    release();
    host.showSaveFilePicker = previous;
  }
});

test("a profile without an identity aborts the file-backed save", async () => {
  const events: string[] = [];
  const host = globalThis as typeof globalThis & { showSaveFilePicker?: unknown };
  const previous = host.showSaveFilePicker;
  host.showSaveFilePicker = () => {
    return promiseFrom(() => {
      events.push("picker");
      return {
        createWritable() {
          return promiseFrom(() => {
            return {
              write() {
                return promiseFrom(() => {
                  events.push("write");
                });
              },
              close() {
                return promiseFrom(() => {
                  events.push("close");
                });
              },
              abort() {
                return promiseFrom(() => {
                  events.push("abort");
                });
              },
            };
          });
        },
      };
    });
  };
  const release = bindIdentityPersistence({
    getIdentity() {
      return promiseFrom(() => {
        return null;
      });
    },
    setIdentity() {
      return promiseFrom(() => {
        throw new Error("unexpected write");
      });
    },
    readNeighborIdentity() {
      return promiseFrom(() => {
        throw new Error("identity was absent");
      });
    },
    writeNeighborIdentity() {
      return promiseFrom(() => {
        throw new Error("unexpected write");
      });
    },
  });
  try {
    {
      expect(saveBrowserIdentityTransfer("a unique long export passphrase")).rejects.toThrow(
        "no identity",
      );
      await Promise.resolve();
    }
    expect(events).toEqual(["picker", "abort"]);
  } finally {
    release();
    host.showSaveFilePicker = previous;
  }
});
