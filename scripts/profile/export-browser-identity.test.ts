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
  host.showSaveFilePicker = async () => {
    events.push("picker");
    return {
      async createWritable() {
        events.push("writable");
        return {
          async write(text: string) {
            events.push("write");
            saved = text;
          },
          async close() {
            events.push("close");
          },
          async abort() {
            events.push("abort");
          },
        };
      },
    };
  };
  const release = bindIdentityPersistence({
    async getIdentity() {
      events.push("identity");
      return { ...keys, screenName: "Ada" };
    },
    async setIdentity() {
      throw new Error("export must not change identity");
    },
    async readNeighborIdentity() {
      events.push("neighbors");
      return null;
    },
    async writeNeighborIdentity() {
      throw new Error("export must not change neighbors");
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
  host.showSaveFilePicker = async () => {
    events.push("picker");
    return {
      async createWritable() {
        return {
          async write() {
            events.push("write");
          },
          async close() {
            events.push("close");
          },
          async abort() {
            events.push("abort");
          },
        };
      },
    };
  };
  const release = bindIdentityPersistence({
    async getIdentity() {
      return null;
    },
    async setIdentity() {
      throw new Error("unexpected write");
    },
    async readNeighborIdentity() {
      throw new Error("identity was absent");
    },
    async writeNeighborIdentity() {
      throw new Error("unexpected write");
    },
  });
  try {
    await expect(saveBrowserIdentityTransfer("a unique long export passphrase")).rejects.toThrow(
      "no identity",
    );
    expect(events).toEqual(["picker", "abort"]);
  } finally {
    release();
    host.showSaveFilePicker = previous;
  }
});
