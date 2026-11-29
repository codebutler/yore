import { describe, expect, test } from "bun:test";
import { BOMB_CHECK_FAILED, exitTolerated, parseVerboseListing } from "./zip.mjs";

describe("exitTolerated", () => {
  test("exits below 3 (Newberry's re-compensated zip)", () => {
    expect(exitTolerated(0, "")).toBe(true);
    expect(exitTolerated(2, "At least one error was detected")).toBe(true);
  });
  test("exit 4 only with the zip-bomb patch's memory failure", () => {
    expect(exitTolerated(4, `file #1:  bad zipfile offset\n${BOMB_CHECK_FAILED}\n`)).toBe(true);
    expect(
      exitTolerated(4, "error: invalid zip file with overlapped components (possible zip bomb)"),
    ).toBe(false);
    expect(exitTolerated(3, BOMB_CHECK_FAILED)).toBe(false);
    expect(exitTolerated(9, "")).toBe(false);
  });
});

describe("parseVerboseListing", () => {
  test("reads length and CRC-32 per member, names with spaces kept", () => {
    const text = [
      "Archive:  g.zip",
      " Length   Method    Size  Cmpr    Date    Time   CRC-32   Name",
      "--------  ------  ------- ---- ---------- ----- --------  ----",
      "   12829  Defl:N     3407  73% 2006-03-18 11:46 816f40c7  US/zCC/CreativeCommonsDeed.htm",
      "       0  Stored        0   0% 2011-09-18 12:31 00000000  US/a dir/",
      "111241552  Defl:N 51617258  54% 2011-09-18 12:31 0aa7cdf5  US/Gen001 file.shp",
      "--------          -------  ---                            -------",
      "111254381         51620665  54%                            3 files",
    ].join("\n");
    const m = parseVerboseListing(text);
    expect(m.size).toBe(3);
    expect(m.get("US/zCC/CreativeCommonsDeed.htm")).toEqual({ length: 12829, crc: 0x816f40c7 });
    expect(m.get("US/Gen001 file.shp")).toEqual({ length: 111241552, crc: 0x0aa7cdf5 });
  });
});
