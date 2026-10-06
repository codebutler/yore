import { expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile, rm, symlink, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeIdentity, createNativeStorage } from "./desktop.ts";
import { resetNativeProfile, SESSION_DATABASES } from "./session-profile.ts";
import { superviseNativeSessions } from "./session-supervisor.ts";

test("repeated logout/restart retains SQLite preferences; reset begins empty and preserves unrelated files", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-sessions-"));
  try {
    await writeFile(join(profile, "keep.txt"), "host-owned");
    let index = 0;
    const loggedOut: boolean[] = [];
    await superviseNativeSessions({
      profile,
      async launch(login) {
        loggedOut.push(login);
        const storage = createNativeStorage(profile);
        const identity = createNativeIdentity(profile);
        try {
          if (index === 0) storage.local.setItem("persist", "same bytes");
          expect(storage.local.getItem("persist")).toBe(index < 3 ? "same bytes" : null);
        } finally {
          identity.dispose();
          storage.dispose();
        }
        return (["logoff", "restart", "reset", null] as const)[index++];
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
    await expect(
      superviseNativeSessions({
        profile,
        async launch() {
          await expect(
            superviseNativeSessions({
              profile,
              async launch() {
                return "reset";
              },
            }),
          ).rejects.toThrow("already in use");
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(await readFile(join(profile, SESSION_DATABASES[0]), "utf8")).toBe("original");
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("reset preflight rejects symlinks before erasing any database", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-sessions-link-"));
  try {
    const keep = join(profile, "keep");
    await writeFile(keep, "external");
    await writeFile(join(profile, SESSION_DATABASES[0]), "preferences");
    await symlink(keep, join(profile, SESSION_DATABASES[1]));
    await expect(resetNativeProfile(profile)).rejects.toThrow("non-file");
    expect(await readFile(join(profile, SESSION_DATABASES[0]), "utf8")).toBe("preferences");
    expect(await readFile(keep, "utf8")).toBe("external");
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
