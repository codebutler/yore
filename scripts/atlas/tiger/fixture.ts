// scripts/atlas/tiger/fixture.ts
// The committed Middlesex County, CT records (test-fixtures/tiger/09007/,
// written by fetch-ct-fixture.mjs), gunzipped, for tests.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { RELEASE_TYPES } from "./layouts.ts";
import { recordFileName, type RecordType, type Vintage } from "./reader.ts";

const ROOT = join(import.meta.dir, "../../../test-fixtures/tiger/09007");

/** The gunzipped text of one committed record file. */
export function ctRecords(vintage: Vintage, type: RecordType): string {
  const name = recordFileName(type, vintage, "09", "007");
  return gunzipSync(readFileSync(join(ROOT, String(vintage), `${name}.gz`))).toString("latin1");
}

/** Every committed record file of one vintage, as `assembleCounty` takes them. */
export function ctFiles(vintage: Vintage): Partial<Record<RecordType, string>> {
  const out: Partial<Record<RecordType, string>> = {};
  const types = RELEASE_TYPES[vintage];
  if (!types) throw new Error(`TIGER/Line ${String(vintage)} has no transcribed layouts`);
  for (const t of types) out[t] = ctRecords(vintage, t);
  return out;
}
