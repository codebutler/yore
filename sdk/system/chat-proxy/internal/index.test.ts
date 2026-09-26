import { describe, expect, test } from "bun:test";
import { manifest } from "../../../../apps/buzz/manifest.ts";

describe("buzz proxy service manifest", () => {
  test("advertises only IRC + primary OSCAR ports", () => {
    const ports = manifest.proxy.listen.map((listener) => listener.port);
    expect(ports).toEqual([6667, 5190]);
    expect(ports).not.toContain(5191);
    expect(ports).not.toContain(5192);
    expect(ports).not.toContain(5193);
  });
});
