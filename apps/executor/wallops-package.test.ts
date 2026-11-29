import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseMacBinary } from "../../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import { listResources } from "../../sdk/system/files/internal/plugins/classic-mac/resource-fork.ts";

const wallops = readFileSync(
  new URL("../../vendor/executor/apps/Wallops.bin", import.meta.url),
).toString("latin1");

describe("bundled Wallops package", () => {
  test("defaults to the local Buzz IRC proxy", () => {
    expect(wallops.includes("10.0.2.1\0")).toBe(true);
    expect(wallops.includes("irc.libera.chat\0")).toBe(false);
  });

  test("preserves the upstream release except for server and SIZE metadata", () => {
    const bytes = Buffer.from(wallops, "latin1");
    const header = requiredFixtureValue(
      parseMacBinary(bytes, bytes.length),
      "preserves the upstream release except for server and SIZE metadata requires parseMacBinary(bytes, bytes.length)",
    );
    expect(header.type).toBe("APPL");
    expect(header.creator).toBe("WLOP");
    const fork = Buffer.from(
      bytes.subarray(header.rsrcOffset, header.rsrcOffset + header.rsrcLength),
    );
    const size = requiredFixtureValue(
      requiredFixtureValue(
        listResources(fork),
        "preserves the upstream release except for server and SIZE metadata requires listResources(fork)",
      ).find((r) => r.type === "SIZE" && r.id === -1),
      'preserves the upstream release except for server and SIZE metadata requires listResources(fork)!.find((r) => r.type === "SIZE" && r.id === -1)',
    );
    expect(fork.readUInt16BE(size.offset + 4)).toBe(0x5a80);
    fork.writeUInt16BE(0x5a00, size.offset + 4);
    const server = fork.indexOf(Buffer.from("10.0.2.1\0"));
    expect(server).toBeGreaterThanOrEqual(0);
    Buffer.from("irc.libera.chat\0").copy(fork, server);
    // Independently extracted from jcs.org/wallops/wallops-2.2.sit,
    // SHA256 adc2b473664ec0960b5b028335566831dd69f4a1de40f79e22bf1337292cca88.
    // In particular, never retain the old shadow-drawing/stack patches.
    expect(createHash("sha256").update(fork).digest("hex")).toBe(
      "57c065aa012d6f4b7dced24a764d34f642d10ab270e0fda70568be2efd7b6e27",
    );
  });
});
