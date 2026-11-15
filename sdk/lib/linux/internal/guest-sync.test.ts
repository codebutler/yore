import { describe, expect, test } from "bun:test";
import { syncGuestFilesystems, type GuestSyncConsole } from "./guest-sync.ts";

function fakeConsole(onWrite: (command: string, emit: (text: string) => void) => void) {
  let sink: ((bytes: Uint8Array) => void) | null = null;
  let unsubscribed = false;
  const encoder = new TextEncoder();
  const console: GuestSyncConsole = {
    onData(cb) {
      sink = cb;
      return () => {
        unsubscribed = true;
        sink = null;
      };
    },
    write(command) {
      onWrite(command, (text) => {
        sink?.(encoder.encode(text));
      });
    },
  };
  return { console, unsubscribed: () => unsubscribed };
}

describe("syncGuestFilesystems", () => {
  test("waits for the post-sync marker rather than accepting command echo", async () => {
    let emitResult = (): void => {};
    const fake = fakeConsole((command, emit) => {
      emit(`old buffered output\r\n# ${command}`);
      const parts = /'(__YORE_SYNC_%s_%s__)\\n' '([0-9]+)' '([0-9]+)'/.exec(command);
      const marker = parts?.[1].replace("%s", parts[2]).replace("%s", parts[3]);
      expect(command).not.toContain(marker);
      emitResult = () => {
        emit(`\r\n${String(marker)}\r\n# `);
      };
    });

    let completed = false;
    const syncing = syncGuestFilesystems(fake.console, { timeoutMs: 1000 }).then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    emitResult();
    await syncing;
    expect(fake.unsubscribed()).toBe(true);
  });

  test("times out and detaches when the guest never confirms sync", async () => {
    const fake = fakeConsole(() => {});
    {
      expect(syncGuestFilesystems(fake.console, { timeoutMs: 5 })).rejects.toThrow(
        "Linux filesystem sync timed out",
      );
      await Promise.resolve();
    }
    expect(fake.unsubscribed()).toBe(true);
  });
});
