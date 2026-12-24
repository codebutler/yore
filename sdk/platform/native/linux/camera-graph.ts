// Who reads a camera that PipeWire has open: `pw-dump` says which streams are
// linked to it, and whose they are. None that is linked is left out: one that
// cannot be told is a reader nobody knows.
import { execFile } from "node:child_process";
import { readlink, stat } from "node:fs/promises";
import { basename } from "node:path";
import { isRecord } from "../../../std/record.ts";

/** A process, or an app the portal let in, which speaks for it; null for one
 *  that cannot be told. */
export type CameraReader = { readonly pid: number } | { readonly app: string } | null;

/** What opens a camera for others. */
const SERVER = "pipewire";
const DUMP_LIMIT_MS = 3000;
const DUMP_BYTES = 32 * 1024 * 1024;
const PORTAL_APP = "pipewire.access.portal.app_id";

/** The readers of the cameras in what `pw-dump` says. A shared screen is no
 *  camera: no device is behind it. `portal` is the portal's process, or 0:
 *  only it may say whom it reads for. */
export function cameraReaders(dump: unknown, portal: number): readonly CameraReader[] {
  interface Part {
    readonly info: Readonly<Record<string, unknown>>;
    readonly props: Readonly<Record<string, unknown>>;
  }
  const parts = new Map<number, Part>();
  const links: Part[] = [];
  for (const each of Array.isArray(dump) ? (dump as readonly unknown[]) : []) {
    if (!isRecord(each) || typeof each["id"] !== "number") continue;
    const info = isRecord(each["info"]) ? each["info"] : {};
    const part = { info, props: isRecord(info["props"]) ? info["props"] : {} };
    parts.set(each["id"], part);
    if (each["type"] === "PipeWire:Interface:Link") links.push(part);
  }
  const cameras = new Set<number>();
  for (const [id, { props }] of parts)
    if (props["media.class"] === "Video/Source" && props["device.api"] !== undefined)
      cameras.add(id);
  const readers = new Map<string, CameraReader>();
  for (const { info } of links) {
    if (!cameras.has(Number(info["output-node-id"]))) continue;
    const reader = parts.get(Number(info["input-node-id"]));
    const client = parts.get(Number(reader?.props["client.id"]))?.props ?? {};
    const app = client[PORTAL_APP];
    // By the kernel, and not by what it says of itself.
    const pid = Number(client["pipewire.sec.pid"]);
    if (!(pid > 0)) readers.set("", null);
    else if (pid === portal && typeof app === "string" && app) readers.set(app, { app });
    else readers.set(String(pid), { pid });
  }
  return [...readers.values()];
}

/** Whether process `pid` is PipeWire, by its file: a name it could give
 *  itself. */
async function isServer(pid: number): Promise<boolean> {
  try {
    const link = `/proc/${String(pid)}/exe`;
    // One that was updated while it runs is "deleted".
    if (basename(await readlink(link)).replace(/ \(deleted\)$/, "") !== SERVER) return false;
    const { uid, mode } = await stat(link);
    return uid === 0 && (mode & 0o022) === 0;
  } catch {
    return false;
  }
}

const dump = (): Promise<unknown> =>
  new Promise((resolve, reject) => {
    execFile(
      "pw-dump",
      ["--no-colors"],
      { timeout: DUMP_LIMIT_MS, maxBuffer: DUMP_BYTES, encoding: "utf8" },
      (error, said) => {
        try {
          if (error) throw new Error(error.message, { cause: error });
          resolve(JSON.parse(said));
        } catch (failure) {
          reject(failure instanceof Error ? failure : new Error(String(failure)));
        }
      },
    );
  });

let isTold = false;
/** Whom process `pid` reads a camera for: null when it is not PipeWire, or
 *  that does not say. `portalPid` finds the portal's process. */
export async function pipeWireReaders(
  pid: number,
  portalPid: () => Promise<number> = () => Promise.resolve(0),
): Promise<readonly CameraReader[] | null> {
  if (!(await isServer(pid))) return null;
  try {
    const [said, portal] = await Promise.all([dump(), portalPid().catch(() => 0)]);
    return cameraReaders(said, portal);
  } catch (error) {
    if (!isTold) console.warn("[camera] PipeWire does not say who reads it:", String(error));
    isTold = true;
    return null;
  }
}
