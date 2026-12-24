import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DBusError } from "./dbus/connection.ts";
import {
  counted,
  type Found,
  kernelReplaced,
  oneAtATime,
  programReplaced,
  readFound,
  servedPackage,
  sized,
  serviceError,
} from "./updates.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yore-updates-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("the computer must start again once the running kernel's modules are gone", () => {
  const kernel = (name: string) => {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "modules.dep"), "");
  };
  // A container has no kernel of its own.
  expect(kernelReplaced("6.1", join(root, "none"))).toBe(false);
  expect(kernelReplaced("6.1", root)).toBe(false);
  kernel("6.1");
  expect(kernelReplaced("6.1", root)).toBe(false);
  kernel("6.2");
  expect(kernelReplaced("6.1", root)).toBe(false);
  // What an update leaves of the old one is no kernel.
  rmSync(join(root, "6.1", "modules.dep"));
  expect(kernelReplaced("6.1", root)).toBe(true);
});

test("a program runs on in a file that is no longer there", () => {
  mkdirSync(join(root, "7"));
  symlinkSync("/usr/lib/yore/bun", join(root, "7", "exe"));
  expect(programReplaced(7, root)).toBe(false);
  mkdirSync(join(root, "8"));
  symlinkSync("/usr/lib/yore/bun (deleted)", join(root, "8", "exe"));
  expect(programReplaced(8, root)).toBe(true);
  expect(programReplaced(9, root)).toBe(false);
});

test("what another program found is read as far as it is that", () => {
  expect(readFound("{")).toBeNull();
  expect(readFound('{"checked":"now"}')).toBeNull();
  expect(
    readFound(
      '{"checked":5,"error":"","waiting":[{"name":"a","version":"2","from":"1","size":3},{"name":7},null]}',
    ),
  ).toEqual({
    checked: 5,
    error: "",
    waiting: [{ name: "a", version: "2", from: "1", size: 3 }],
    wayBack: null,
  });
});

test("the service's own words reach the user, and the bus's do not", () => {
  const own = new DBusError("computer.yore.Updates.Error.Failed", "Another update runs.");
  expect(serviceError(own).message).toBe("Another update runs.");
  const bus = new DBusError(
    "org.freedesktop.DBus.Error.AccessDenied",
    'Rejected send message, 1 matched rules; type="method_call"',
  );
  expect(serviceError(bus).message).toBe(
    "Couldn't reach Yore's update service. Nothing was changed.",
  );
});

test("a package can be had again with its signature only", async () => {
  const asked: string[] = [];
  const server =
    (...statuses: number[]) =>
    (address: string) => {
      asked.push(address);
      const status = statuses.shift() ?? 404;
      return Promise.resolve(new Response(null, { status, headers: { "content-length": "7" } }));
    };
  expect(await servedPackage("https://x/a", server(200, 200))).toEqual({ size: 7 });
  expect(asked).toEqual(["https://x/a", "https://x/a.sig"]);
  expect(await servedPackage("https://x/a", server(404, 404))).toBeNull();
  expect(await servedPackage("https://x/a", server(200, 404))).toBeNull();
  // Not known is not the same as gone.
  const unsure = await servedPackage("https://x/a", server(503, 503)).catch((e: unknown) => e);
  expect(String(unsure)).toContain("503");
  for (const refused of [403, 429])
    await expect(servedPackage("https://x/a", server(refused, refused))).rejects.toThrow(
      String(refused),
    );
  expect(await servedPackage("https://x/a", server(410, 403))).toBeNull();
  await expect(servedPackage("file:///x/a", server(200, 200))).rejects.toThrow("no web server");
});

test("how much of an earlier Yore is here is said with its size, where that is known", () => {
  const wayBack = { version: "2-1", from: "repository", older: null, size: 90 } as const;
  const run = {
    kind: "update",
    phase: "downloading",
    step: "downloading yore-desktop-2-1-aarch64",
    done: 30,
    total: 0,
    packages: [],
    question: null,
    outcome: null,
    error: "",
  } as const;
  expect(sized(run, wayBack)).toEqual({ ...run, total: 90 });
  expect(sized(run, null)).toBe(run);
  const others = { ...run, step: "downloading mesa-2-1-aarch64", total: 0 };
  expect(sized(others, wayBack)).toBe(others);
  const known = { ...run, total: 40 };
  expect(sized(known, wayBack)).toBe(known);
});

test("a count that was overtaken does not write over what is newer", () => {
  const known: Found = { checked: 5, error: "", waiting: [], wayBack: null };
  const next = { ...known, waiting: [{ name: "a", version: "2", from: "1", size: 3 }] };
  expect(counted(known, known, next)).toBe(next);
  expect(counted(known, known, { ...known })).toBeNull();
  expect(counted(known, { ...known }, next)).toBe(next);
  expect(counted(known, { ...known, checked: 6 }, next)).toBe("overtaken");
});

test("what is wanted while it runs is done once more at its end, not beside it", async () => {
  const ends: (() => void)[] = [];
  let again = 0;
  const work = oneAtATime(
    () => new Promise<void>((resolve) => void ends.push(resolve)),
    () => again++,
  );
  const first = work();
  await work();
  await work();
  expect([ends.length, again]).toEqual([1, 0]);
  ends[0]?.();
  await first;
  expect(again).toBe(1);
  const second = work();
  ends[1]?.();
  await second;
  expect([ends.length, again]).toEqual([2, 1]);
});

test("what there is to go back to is kept with what was found", () => {
  const found = (wayBack: unknown) =>
    readFound(JSON.stringify({ checked: 5, error: "", waiting: [], wayBack }))?.wayBack;
  const wayBack = { version: "2-1", from: "nowhere", older: "1-1", size: 0 };
  expect(found(wayBack)).toEqual({ version: "2-1", from: "nowhere", older: "1-1", size: 0 });
  expect(found({ ...wayBack, older: 7 })?.older).toBeNull();
  expect(found({ ...wayBack, from: "elsewhere" })).toBeNull();
});
