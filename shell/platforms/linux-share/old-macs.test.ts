// When the Macs are given which of the shared folders.
import { afterEach, beforeEach, expect, spyOn, test as anywhere } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineHost } from "../../../sdk/platform/machine-host.ts";
import type { StationClient } from "../../../sdk/system/appletalk/internal/client.ts";
import { OP, RecordReader, RecordWriter } from "../../../sdk/system/appletalk/internal/records.ts";
import { withOldMacs } from "./old-macs.ts";

// (Files are reached through /proc.)
const test = anywhere.skipIf(process.platform !== "linux");

let root = "";
let warn: { mockRestore(): void };
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yore-old-macs-")));
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

/** The names of the volumes in a serverStart. */
function volumesIn(payload: Uint8Array): string[] {
  const r = new RecordReader(payload);
  r.str();
  return Array.from({ length: r.u16() }, () => {
    r.u16();
    r.u8();
    return r.str();
  });
}

test("a folder whose disk does not answer comes later, and the others do not wait", async () => {
  const at = (...names: string[]) => join(root, ...names);
  mkdirSync(at("Quick"));
  // In it lies what a save left, and the Trash does not answer.
  mkdirSync(at("Around", "Slow", ".yore-write-macs-a-1-1-x"), { recursive: true });
  writeFileSync(at("Around", "Slow", ".yore-write-macs-a-1-1-x", "note"), "old");
  const share = (path: string) => ({ name: path, path, change: true });
  const file = at("sharing.json");
  const describe = (...folders: string[]) => {
    const said = { computer: "Attic", machines: true, folders: folders.map(share) };
    // (Whole at once, as it is written.)
    writeFileSync(`${file}.new`, JSON.stringify(said));
    renameSync(`${file}.new`, file);
  };
  describe(at("Quick"), at("Around"), at("Around", "Slow"));
  // Shared while the Macs run, with something of an earlier run in it too.
  const left = at("Quick", "Later", ".yore-write-macs-a-1-1-x");
  let wasLeft = true;
  const trash = Promise.withResolvers<string>();
  const given: string[][] = [];
  const spawn = (): StationClient => ({
    alive: true,
    open: () => Promise.resolve(),
    sendFrame: () => {},
    volumeReply: () => {},
    setTrace: () => {},
    request(op, payload = new Uint8Array(0)) {
      if (op === OP.serverStart) {
        given.push(volumesIn(payload));
        wasLeft = existsSync(left);
      }
      const answers: Record<number, Uint8Array> = {
        [OP.serverStart]: new RecordWriter().u16(65280).u8(42).done(),
        [OP.serverSessions]: new RecordWriter().u16(0).done(),
      };
      return Promise.resolve({ status: 0, payload: answers[op] ?? new Uint8Array(0) });
    },
    close: () => Promise.resolve(),
  });
  const wire = { send: () => {}, unplug: () => {} };
  const bare = { plug: () => Promise.resolve(wire) } as unknown as MachineHost;
  let stays = 0;
  const macs = withOldMacs(bare, {
    file,
    renameNew: null,
    trash: { trash: () => trash.promise } as never,
    notify: () => {},
    app: {
      stay: () => {
        stays++;
        return () => void stays--;
      },
      hasWindow: () => false,
      show: () => {
        throw new Error("Nothing takes long");
      },
    },
    spawn,
    waitMs: 20,
  });
  const starts = async (count: number) => {
    while (given.length < count) await new Promise((next) => setTimeout(next, 1));
  };
  const mac = await macs.host.plug("mac", "02:00:00:00:00:01", () => {});
  await starts(1);
  // Nor is the one around it given: all of the other can be reached there.
  expect(given).toEqual([["Quick"]]);
  trash.resolve("note");
  await starts(2);
  expect(given[1]).toEqual(["Quick", "Around", "Slow"]);

  // One that is shared later is settled first; the one around it stays.
  mkdirSync(left, { recursive: true });
  describe(at("Quick"), at("Quick", "Later"));
  while (!given.some((names) => names.includes("Later")))
    await new Promise((next) => setTimeout(next, 1));
  expect(wasLeft).toBe(false);
  expect(given.slice(2).every((names) => names.includes("Quick"))).toBe(true);

  // The app stays until what the last Mac wrote is stored.
  expect(stays).toBe(1);
  mac.unplug();
  await macs.host.quitting?.();
  expect(stays).toBe(0);
  await macs.end();
});
