import { required as requireFixture } from "../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSharedFileHistory } from "../../../../scripts/native/shared-filesystem-history-check.ts";
import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";

test("shared history journey on real SQLite", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-shared-history-"));
  const fs = createNativeSqliteUserFs({ rootDirectory: root });
  try {
    expect((await checkSharedFileHistory(fs)).length).toBeGreaterThan(15);
  } finally {
    await fs.dispose();
    await rm(root, { recursive: true });
  }
});

test("recovery leaves a concurrent owner live and closes an abandoned owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-shared-owner-"));
  const first = createNativeSqliteUserFs({ rootDirectory: root });
  const second = createNativeSqliteUserFs({ rootDirectory: root });
  try {
    await first.init();
    const file = await first.write("/work", { type: "file", body: "original" });
    const session = await first.beginSessionById(file.id, { app: "brush" });
    await first.patchById(file.id, { body: "unsaved session close" }, { session: session.sid });
    await second.init();
    expect((await second.getSession(session.sid))?.endedAt).toBeNull();
    await first.dispose(); // Backend retirement without an app closing its session.
    await second.sweepSessions();
    expect((await second.getSession(session.sid))?.endReason).toBe("crash");
    expect((await second.listVersionsById(file.id)).some((v) => v.reason === "close")).toBe(true);
    expect((await second.readById(file.id)).body).toBe("unsaved session close");
  } finally {
    await first.dispose();
    await second.dispose();
    await rm(root, { recursive: true });
  }
});

test("a killed Bun process releases its SQLite owner lock for exact crash recovery", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-crashed-owner-"));
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
 const {createNativeSqliteUserFs}=await import(${JSON.stringify(import.meta.resolve("./backends/native-sqlite-user-fs.ts"))});
 const fs=createNativeSqliteUserFs({rootDirectory:${JSON.stringify(root)}});
 await fs.init();const file=await fs.write("/work",{type:"file",body:"before"});
 const session=await fs.beginSessionById(file.id,{app:"brush"});
 await fs.patchById(file.id,{body:"last committed stroke"},{session:session.sid});
 console.log(JSON.stringify({id:file.id,sid:session.sid}));
 await Bun.sleep(60000);
 `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const fs = createNativeSqliteUserFs({ rootDirectory: root });
  try {
    const reader = child.stdout.getReader();
    let line = "";
    while (!line.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Owner child exited before ready");
      line += new TextDecoder().decode(chunk.value);
    }
    reader.releaseLock();
    const parsed: unknown = JSON.parse(line);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      !("id" in parsed) ||
      typeof parsed.id !== "string" ||
      !("sid" in parsed) ||
      typeof parsed.sid !== "string"
    ) {
      throw new Error("Owner child emitted an invalid ready record");
    }
    const { id, sid } = parsed;
    await fs.init();
    expect((await fs.getSession(sid))?.endedAt).toBeNull();
    child.kill("SIGKILL");
    await child.exited;
    await fs.sweepSessions();
    expect((await fs.getSession(sid))?.endReason).toBe("crash");
    expect((await fs.readById(id)).body).toBe("last committed stroke");
    const close = (await fs.getSession(sid))?.closeVid;
    expect(
      (
        await fs.readVersionById(
          id,
          requireFixture(close, "shared-history.test.ts:79: expected close"),
        )
      )?.snapshot.body,
    ).toBe("last committed stroke");
  } finally {
    child.kill();
    await child.exited;
    await fs.dispose();
    await rm(root, { recursive: true });
  }
});
