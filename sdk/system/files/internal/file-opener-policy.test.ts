import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  extensionClaimants,
  needsContentDetection,
  resolveFileHandler,
} from "./file-opener-policy.ts";
import { inspect, isMegaDriveRom } from "./plugins/mega-drive.ts";
import { looksBinary } from "./binary.ts";

const apps = {
  text: { openMimes: ["text/plain", "text/markdown"], openExts: ["md", "txt"] },
  retro: { openExts: ["md", "gen"] },
};

function rom() {
  const bytes = new Uint8Array(0x200);
  bytes.set(new TextEncoder().encode("SEGA MEGA DRIVE"), 0x100);
  return bytes;
}

test("contested .md ROM resolves to Retro from detection data", async () => {
  const bytes = rom();
  const entry = { name: "game.md", mime: "application/octet-stream" };
  expect(extensionClaimants(entry.name, apps)).toEqual(["text", "retro"]);
  expect(needsContentDetection(entry, apps)).toBe(true);
  let requested = 0;
  const detection = await inspect(
    { path: "/game.md" },
    {
      readHead: (_path, n) => {
        return fixturePromise(() => {
          requested = n ?? 0;
          return bytes.subarray(0, n);
        });
      },
    },
  );
  expect(requested).toBe(0x120);
  expect(detection?.openWith).toBe("retro");
  expect(resolveFileHandler(entry, apps, detection)).toBe("retro");
});

test("contested Markdown resolves to Text", async () => {
  const bytes = new TextEncoder().encode("# Notes\nHello world\n");
  const entry = { name: "notes.md", mime: "application/octet-stream" };
  expect(
    await inspect({ path: "/notes.md" }, { readHead: () => fixturePromise(() => bytes) }),
  ).toBeNull();
  expect(resolveFileHandler(entry, apps, { mime: "text/plain" })).toBe("text");
});

test("uncontested extension and creator retain their resolution", () => {
  expect(needsContentDetection({ name: "game.gen" }, apps)).toBe(false);
  expect(resolveFileHandler({ name: "game.gen" }, apps)).toBe("retro");
  expect(needsContentDetection({ name: "game.md", creator: "text" }, apps)).toBe(false);
  expect(
    resolveFileHandler({ name: "game.md", creator: "text" }, apps, { openWith: "retro" }),
  ).toBe("text");
});

test("signatures and binary hint use only supplied bytes", () => {
  expect(isMegaDriveRom(rom())).toBe(true);
  expect(isMegaDriveRom(new TextEncoder().encode("# Real Markdown"))).toBe(false);
  expect(looksBinary(rom())).toBe(true);
  expect(looksBinary(new TextEncoder().encode("# Notes\nSome prose\n"))).toBe(false);
});
