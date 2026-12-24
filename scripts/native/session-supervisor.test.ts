import { promiseFrom } from "../../sdk/std/promise.ts";
import { rejection } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile, rm, symlink, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeIdentity, createNativeStorage } from "./desktop.ts";
import { resetNativeProfile, SESSION_DATABASES } from "./session-profile.ts";
import { launchNativeSession, superviseNativeSessions } from "./session-supervisor.ts";

test("repeated logout/restart retains SQLite preferences; reset begins empty and preserves unrelated files", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-sessions-"));
  try {
    await writeFile(join(profile, "keep.txt"), "host-owned");
    let index = 0;
    const loggedOut: boolean[] = [];
    await superviseNativeSessions({
      profile,
      launch(login) {
        return promiseFrom(() => {
          loggedOut.push(login);
          const storage = createNativeStorage(profile);
          const identity = createNativeIdentity(profile);
          try {
            if (index === 0) storage.local.set("persist", "same bytes");
            expect(storage.local.get("persist")).toBe(index < 3 ? "same bytes" : null);
          } finally {
            identity.dispose();
            storage.dispose();
          }
          return (["logoff", "restart", "reset", null] as const)[index++];
        });
      },
    });
    expect(loggedOut).toEqual([false, true, false, false]);
    expect(await readFile(join(profile, "keep.txt"), "utf8")).toBe("host-owned");
    expect(await readdir(profile)).not.toContain(".desktop-session-lock");
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("failed session never resets or restarts, and profile exclusion rejects a second owner", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-sessions-failure-"));
  const failure = new Error("flush failed");
  try {
    await writeFile(join(profile, SESSION_DATABASES[0]), "original");
    {
      expect(
        superviseNativeSessions({
          profile,
          async launch() {
            {
              expect(
                superviseNativeSessions({
                  profile,
                  launch() {
                    return promiseFrom(() => {
                      return "reset";
                    });
                  },
                }),
              ).rejects.toThrow("already in use");
              await Promise.resolve();
            }
            throw failure;
          },
        }),
      ).rejects.toBe(failure);
      await Promise.resolve();
    }
    expect(await readFile(join(profile, SESSION_DATABASES[0]), "utf8")).toBe("original");
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("a session that has saved everything but cannot end is stopped, and what it asked for is done", async () => {
  const config = { library: "", profile: "", repository: "", loggedOut: false };
  const launch = (program: string, endedWithin: number) =>
    launchNativeSession(config, [process.execPath, "-e", program], endedWithin);
  const receipt = `process.send({ kind: "session-ended", action: "restart" });`;
  // Its own thread never comes back: no timer in it could end it.
  const stuck = `setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0), 50);`;
  expect(await launch(receipt + stuck, 500)).toBe("restart");
  expect(await launch(`${receipt} process.disconnect();`, 60_000)).toBe("restart");
  // A session that failed after its receipt is no success.
  const failed = launch(`${receipt} setTimeout(() => process.exit(3), 50);`, 60_000);
  expect((await rejection(failed)).message).toContain("exit 3");
});

test("reset preflight rejects symlinks before erasing any database", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-sessions-link-"));
  try {
    const keep = join(profile, "keep");
    await writeFile(keep, "external");
    await writeFile(join(profile, SESSION_DATABASES[0]), "preferences");
    await symlink(keep, join(profile, SESSION_DATABASES[1]));
    {
      expect(resetNativeProfile(profile)).rejects.toThrow("non-file");
      await Promise.resolve();
    }
    expect(await readFile(join(profile, SESSION_DATABASES[0]), "utf8")).toBe("preferences");
    expect(await readFile(keep, "utf8")).toBe("external");
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
