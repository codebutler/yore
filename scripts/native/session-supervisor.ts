import { z } from "zod";
const receiptSchema = z.object({
  kind: z.literal("session-ended"),
  action: z.enum(["logoff", "restart", "reset"]).nullable(),
});
import { mkdir, rmdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { SessionAction } from "../../sdk/platform/session.ts";
import type { NativeSessionConfig } from "./desktop-session.ts";
import { resetNativeProfile } from "./session-profile.ts";

export async function superviseNativeSessions(options: {
  profile: string;
  launch(loggedOut: boolean): Promise<SessionAction | null>;
}): Promise<void> {
  await mkdir(options.profile, { recursive: true, mode: 0o700 });
  const lock = resolve(options.profile, ".desktop-session-lock");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    throw new Error(
      `Profile is already in use or has an interrupted session: ${lock}. Close its desktop before removing a stale lock.`,
      { cause: error },
    );
  }
  try {
    let loggedOut = false;
    for (;;) {
      const action = await options.launch(loggedOut);
      if (action === null) break;
      if (action === "reset") await resetNativeProfile(options.profile);
      loggedOut = action === "logoff";
    }
  } catch (error) {
    try {
      await rmdir(lock);
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Session and profile lock cleanup failed");
    }
    throw error;
  }
  await rmdir(lock);
}

export async function launchNativeSession(
  config: NativeSessionConfig,
  command = [process.execPath, resolve(import.meta.dir, "desktop-session.ts")],
): Promise<SessionAction | null> {
  let receipt: { action: SessionAction | null } | null = null;
  let invalid = false;
  const child = Bun.spawn([...command, JSON.stringify(config)], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    ipc(message: unknown) {
      const parsed = receiptSchema.safeParse(message);
      if (receipt || !parsed.success) {
        invalid = true;
        return;
      }
      receipt = parsed.data;
    },
  });
  let interrupted = false;
  const forward = (signal: NodeJS.Signals) => {
    interrupted = true;
    child.kill(signal);
  };
  const interrupt = () => {
    forward("SIGINT");
  };
  const terminate = () => {
    forward("SIGTERM");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    const status = await child.exited;
    const readState = () => ({ receipt, invalid, interrupted });
    const state = readState();
    if (status !== 0 || state.invalid || !state.receipt)
      throw new Error(`Native session failed (exit ${String(status)}); restart cancelled`);
    return state.interrupted ? null : state.receipt.action;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}
