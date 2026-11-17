import { fixturePromise } from "../../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../../std/testing/required.ts";
import { describe, test, expect } from "bun:test";
import { parseMacBinary, buildMacBinary, crc16xmodem } from "./macbinary.ts";
import { foldIngest, inspect } from "./index.ts";

// Loose structural views of the plugin's return shapes — tests assert
// fields without importing internal types.
interface DetLike {
  mime?: string;
  kind?: string | null;
  description?: string;
  icon?: string | null;
  openWith?: string;
  section?: { title?: string; fields: Record<string, string>; covers?: string[] };
}
interface RecLike {
  type?: string;
  creator?: string;
  macType?: string;
  macCreator?: string;
  icon?: { base: string };
  blob?: Blob;
  forks?: { rsrc?: Blob };
}

const enc = new TextEncoder();

function fixture(over: Partial<Parameters<typeof buildMacBinary>[0]> = {}) {
  return buildMacBinary({
    name: "TeachText",
    type: "APPL",
    creator: "ttxt",
    finderFlags: 0,
    data: enc.encode("data-fork-bytes"),
    rsrc: enc.encode("rsrc-fork-bytes-here"),
    ...over,
  });
}

describe("crc16xmodem", () => {
  test("known vector", () => {
    // CRC-16/XMODEM("123456789") = 0x31C3 — the standard check value.
    expect(crc16xmodem(enc.encode("123456789"))).toBe(0x31c3);
  });
});

describe("parseMacBinary", () => {
  test("round-trips the encoder", () => {
    const bytes = fixture();
    expect(bytes.length % 128).toBe(0);
    const h = parseMacBinary(bytes, bytes.length);
    expect(h).not.toBeNull();
    expect(requireFixture(h, "macbinary.test.ts:52: expected h").name).toBe("TeachText");
    expect(requireFixture(h, "macbinary.test.ts:53: expected h").type).toBe("APPL");
    expect(requireFixture(h, "macbinary.test.ts:54: expected h").creator).toBe("ttxt");
    expect(requireFixture(h, "macbinary.test.ts:55: expected h").dataLength).toBe(15);
    expect(requireFixture(h, "macbinary.test.ts:56: expected h").rsrcLength).toBe(20);
    expect(requireFixture(h, "macbinary.test.ts:57: expected h").crcValid).toBe(true);
    // Fork extents: data right after the header, rsrc on the next
    // 128-byte boundary.
    expect(requireFixture(h, "macbinary.test.ts:60: expected h").dataOffset).toBe(128);
    expect(requireFixture(h, "macbinary.test.ts:61: expected h").rsrcOffset).toBe(256);
  });

  test("finder flags recombine from high+low bytes", () => {
    const bytes = fixture({ finderFlags: 0x4400 }); // invisible + custom icon
    expect(
      requireFixture(
        parseMacBinary(bytes, bytes.length),
        "macbinary.test.ts:66: expected parseMacBinary(bytes, bytes.length)",
      ).finderFlags,
    ).toBe(0x4400);
  });

  test("rejects a corrupted CRC", () => {
    const bytes = fixture();
    bytes[124] ^= 0xff;
    expect(parseMacBinary(bytes, bytes.length)).toBeNull();
  });

  test("rejects non-MacBinary content", () => {
    expect(parseMacBinary(new Uint8Array(128), 128)).toBeNull();
    const text = new Uint8Array(256);
    text.set(enc.encode("Just some plain text file content."));
    expect(parseMacBinary(text, 256)).toBeNull();
    expect(parseMacBinary(fixture().slice(0, 64), 64)).toBeNull();
  });

  test("rejects fork lengths that overflow the container", () => {
    const bytes = fixture();
    expect(parseMacBinary(bytes, bytes.length - 128)).toBeNull();
  });
});

describe("foldIngest", () => {
  test("folds a .bin into one record with xattrs + rsrc fork", async () => {
    const plan = requireFixture(
      foldIngest("TeachText.bin", fixture()),
      'macbinary.test.ts:91: expected foldIngest("TeachText.bin", fixture())',
    );
    expect(plan).not.toBeNull();
    expect(plan.nameHint).toBe("TeachText");
    const rec = plan.record as RecLike;
    expect(rec.type).toBe("file");
    expect(rec.creator).toBe("executor");
    expect(rec.macType).toBe("APPL");
    expect(rec.macCreator).toBe("ttxt");
    expect(rec.icon).toEqual({ base: "px-apple" });
    expect(plan.record).not.toHaveProperty("kind");
    expect(await requireFixture(rec.blob, "macbinary.test.ts:100: expected rec.blob").text()).toBe(
      "data-fork-bytes",
    );
    expect(
      await requireFixture(
        requireFixture(rec.forks, "macbinary.test.ts:101: expected rec.forks").rsrc,
        "macbinary.test.ts:101: expected rec.forks!.rsrc",
      ).text(),
    ).toBe("rsrc-fork-bytes-here");
  });

  test("empty resource fork omits the forks bag", () => {
    const plan = requireFixture(
      foldIngest("x.bin", fixture({ rsrc: new Uint8Array(0) })),
      'macbinary.test.ts:105: expected foldIngest("x.bin", fixture({ rsrc: new Uint8Array(0) }))',
    );
    expect((plan.record as RecLike).forks).toBeUndefined();
    expect(plan.record.icon).toEqual({ base: "px-apple" });
  });

  test("slashes in the Mac name can't become path segments", () => {
    const plan = requireFixture(
      foldIngest("x.bin", fixture({ name: "Read Me 1/2" })),
      'macbinary.test.ts:111: expected foldIngest("x.bin", fixture({ name: "Read Me 1/2" }))',
    );
    expect(plan.nameHint).toBe("Read Me 1-2");
  });

  test("declines non-MacBinary bytes", () => {
    expect(foldIngest("x.bin", new Uint8Array(256))).toBeNull();
  });
});

describe("inspect", () => {
  const io = {
    readBlob: () => fixturePromise(() => null),
    readFork: () => fixturePromise(() => null),
    readHead: () => fixturePromise(() => null),
  };

  test("folded record: fields + openWith from the record alone", async () => {
    const det = (await inspect(
      {
        path: "/Home/x",
        macType: "APPL",
        macCreator: "ttxt",
        finderFlags: 0x4000,
        forks: { rsrc: new Blob([new Uint8Array(2048)]) },
      },
      io,
    )) as DetLike;
    expect(det.openWith).toBe("executor");
    expect(det.icon).toBe("px-apple");
    expect(det.description).toContain("application");
    expect(requireFixture(det.section, "macbinary.test.ts:141: expected det.section").title).toBe(
      "Classic Mac",
    );
    expect(
      requireFixture(det.section, "macbinary.test.ts:142: expected det.section").fields.Type,
    ).toBe("APPL");
    expect(
      requireFixture(det.section, "macbinary.test.ts:143: expected det.section").fields[
        "Resource Fork"
      ],
    ).toBe("2.0 KB");
    expect(
      requireFixture(det.section, "macbinary.test.ts:144: expected det.section").fields.Invisible,
    ).toBe("Yes");
    expect(
      requireFixture(det.section, "macbinary.test.ts:145: expected det.section").covers,
    ).toContain("macType");
  });

  test("raw .bin on any mount parses via io", async () => {
    const bytes = fixture();
    const blob = new Blob([bytes]);
    const det = (await inspect(
      { path: "/Discs/CD/TeachText.bin", name: "TeachText.bin" },
      { ...io, readBlob: () => fixturePromise(() => blob) },
    )) as DetLike;
    expect(det.mime).toBe("application/x-macbinary");
    expect(det.openWith).toBe("executor");
    expect(
      requireFixture(det.section, "macbinary.test.ts:157: expected det.section").fields.Creator,
    ).toBe("ttxt");
  });

  test("hfs disk image claims only with a real volume signature", async () => {
    const withSig = new Uint8Array(1536);
    withSig[1024] = 0x42;
    withSig[1025] = 0x44;
    const det = (await inspect(
      { path: "/Home/System.dsk", name: "System.dsk" },
      { ...io, readHead: () => fixturePromise(() => withSig) },
    )) as DetLike;
    expect(det.openWith).toBe("executor");
    expect(
      await inspect(
        { path: "/Home/random.img", name: "random.img" },
        { ...io, readHead: () => fixturePromise(() => new Uint8Array(1536)) },
      ),
    ).toBeNull();
  });

  test("sit/hqx identify without claiming an opener", async () => {
    const det = (await inspect({ path: "/Home/x", name: "Game.sit" }, io)) as DetLike;
    expect(det.kind).toBe("archive");
    expect(det.openWith).toBeUndefined();
  });
});
