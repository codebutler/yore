// scripts/atlas/tiger/fixture.ts
// The committed Middlesex County, CT records (test-fixtures/tiger/09007/,
// written by fetch-ct-fixture.mjs), gunzipped, for tests.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { recordFileName, type RecordType, type Vintage } from "./reader.ts";

const ROOT = join(import.meta.dir, "../../../test-fixtures/tiger/09007");

/** The gunzipped text of one committed record file. */
export function ctRecords(vintage: Vintage, type: RecordType): string {
  const name = recordFileName(type, vintage, "09", "007");
  return gunzipSync(readFileSync(join(ROOT, String(vintage), `${name}.gz`))).toString("latin1");
}

const TYPES: Record<Vintage, RecordType[]> = {
  1992: ["1", "2", "4", "5", "6", "7", "NAM"],
  2000: ["1", "2", "4", "5", "6", "7", "C"],
  2006: ["1", "2", "4", "5", "6", "7", "C"],
};

/** Every committed record file of one vintage, as `assembleCounty` takes them. */
export function ctFiles(vintage: Vintage): Partial<Record<RecordType, string>> {
  const out: Partial<Record<RecordType, string>> = {};
  for (const t of TYPES[vintage]) out[t] = ctRecords(vintage, t);
  return out;
}
