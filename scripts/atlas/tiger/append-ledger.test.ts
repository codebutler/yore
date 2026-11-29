import { afterAll, describe, expect, test } from "bun:test";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppendLedger } from "./append-ledger.ts";
import { parseRecords } from "./buckets.ts";

const root = mkdtempSync(join(tmpdir(), "append-ledger-test-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Overwrites `length` bytes at `offset` with NULs: a writeback the disk lost (run 44864338132). */
function zero(path: string, offset: number, length: number): void {
  const fd = openSync(path, "r+");
  try {
    writeSync(fd, new Uint8Array(length), 0, length, offset);
  } finally {
    closeSync(fd);
  }
}

const RECORD = JSON.stringify({ county: "09007", chain: { tlid: 1, primary: "Río Main St" } });

function written(name: string, appends = 3): { ledger: AppendLedger; path: string } {
  const ledger = new AppendLedger();
  const path = join(root, name);
  for (let i = 0; i < appends; i++) ledger.append(path, `${RECORD}\n${RECORD}\n`);
  return { ledger, path };
}

describe("AppendLedger", () => {
  test("reads back exactly what was appended, multi-byte text included", () => {
    const { ledger, path } = written("ok.ndjson");
    expect(ledger.readText(path)).toBe(`${RECORD}\n`.repeat(6));
    const lines: string[] = [];
    ledger.forEachLine(path, (l) => lines.push(l), 7);
    expect(lines).toEqual(Array<string>(6).fill(RECORD));
  });

  test("a block of NULs where the disk lost a write fails naming the file, not as a parse error", () => {
    const { ledger, path } = written("lost.ndjson");
    // The bare parse error the publish run died with, for the record.
    zero(path, RECORD.indexOf("Main"), 8);
    expect(() => parseRecords(readFileSync(path, "utf8"))).toThrow(/line 1 .*Unterminated string/);
    expect(() => ledger.readText(path)).toThrow(/lost\.ndjson: not what this build wrote/);
    expect(() => {
      ledger.forEachLine(path, () => {});
    }).toThrow(/lost\.ndjson/);
  });

  test("a short or missing file fails naming it", () => {
    const { ledger, path } = written("short.ndjson");
    truncateSync(path, 10);
    expect(() => ledger.readText(path)).toThrow(
      /short\.ndjson: not what this build wrote \(appended \d+ bytes.*read 10 bytes/,
    );
    rmSync(path);
    expect(() => ledger.readText(path)).toThrow(/short\.ndjson: missing/);
  });

  test("a file the build never appended to is refused", () => {
    const ledger = new AppendLedger();
    expect(() => ledger.readText(join(root, "never.ndjson"))).toThrow(/appended nothing/);
  });

  test("an error inside a line's handler names the file and record", () => {
    const { ledger, path } = written("handler.ndjson");
    let n = 0;
    expect(() => {
      ledger.forEachLine(path, () => {
        if (++n === 4) throw new Error("boom");
      });
    }).toThrow(/handler\.ndjson record 4: boom/);
  });
});

test("parseRecords names the bucket, line and offset of a line that does not parse", () => {
  const text = `${RECORD}\n${RECORD.slice(0, 40)}\n${RECORD}\n`;
  expect(() => parseRecords(text, "bucket -146,82")).toThrow(
    new RegExp(
      `bucket -146,82 line 2 \\(character ${String(RECORD.length + 1)}\\): .*Unterminated string`,
    ),
  );
});
