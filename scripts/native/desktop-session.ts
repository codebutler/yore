#!/usr/bin/env bun
import { z } from "zod";
// One fresh runtime per session, shared by development and packaged launchers.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { startNativeDesktop, type NativeTrace } from "./desktop.ts";
import type { SessionAction } from "../../sdk/platform/session.ts";

export type NativeSessionConfig = {
  library: string;
  libraryArtifact?: { path: string; sha256: string };
  profile: string;
  repository: string;
  loggedOut: boolean;
  appId?: string;
  trace?: string;
  rtcLibrary?: string;
  /** The natives are linked into `library` (a single-file executable). */
  linked?: boolean;
};

const sessionConfigSchema = z.looseObject({
  library: z.string(),
  libraryArtifact: z.object({ path: z.string(), sha256: z.string() }).optional(),
  profile: z.string(),
  repository: z.string(),
  loggedOut: z.boolean(),
  appId: z.string().optional(),
  trace: z.string().optional(),
  rtcLibrary: z.string().optional(),
  linked: z.boolean().optional(),
});
export function parseNativeSessionConfig(serialized: string | undefined): NativeSessionConfig {
  if (serialized === undefined) throw new TypeError("Native session configuration is missing");
  return sessionConfigSchema.parse(JSON.parse(serialized));
}
export async function runNativeSession(config: NativeSessionConfig): Promise<void> {
  const records: NativeTrace[] = [];
  let dropped = 0;
  let action: SessionAction | null = null;
  try {
    const failures: unknown[] = [];
    let desktop: Awaited<ReturnType<typeof startNativeDesktop>> | null = null;
    try {
      desktop = await startNativeDesktop({
        ...config,
        onSessionEnd(next) {
          action = next;
        },
        trace: config.trace
          ? (record) => {
              if (records.length >= 20000) {
                records.shift();
                dropped++;
              }
              records.push(record);
            }
          : undefined,
      });
      await desktop.ready;
      if (desktop.active) console.log("Native desktop ready.");
      if (config.appId && desktop.active) await desktop.owner.runtime.openApp(config.appId);
      await desktop.closed;
      await desktop.transition;
    } catch (error) {
      failures.push(error);
    }
    try {
      await desktop?.dispose();
    } catch (error) {
      if (!failures.includes(error)) failures.push(error);
    }
    try {
      if (config.trace) {
        await mkdir(resolve(config.trace, ".."), { recursive: true });
        await writeFile(
          config.trace,
          JSON.stringify({
            schema: 1,
            backend: "native-skia-metal",
            library: config.libraryArtifact ?? { path: config.library },
            repository: config.repository,
            dropped,
            records,
          }) + "\n",
        );
      }
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Native session failed");
    process.send?.({ kind: "session-ended", action });
  } finally {
    // Release only our IPC channel. The launcher still waits for natural exit;
    // remaining timers/resources cannot be hidden by this receipt.
    process.disconnect?.();
  }
}

if (import.meta.main) await runNativeSession(parseNativeSessionConfig(process.argv[2]));
