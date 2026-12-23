import fs from "node:fs";
import path from "node:path";
import { expect, test } from "bun:test";
import { APP_TABLE } from "../../../shell/app-table.ts";
import { TEST_APP_TABLE } from "../../../test-fixtures/test-app-table.ts";
import { CREDITS } from "./credits.ts";
import type { AppCredit } from "../apps.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const COPYLEFT_RE = /\b(GPL|LGPL|AGPL|MPL)\b/i;

function verifyCredit(owner: string, credit: AppCredit): void {
  expect(credit.name.trim().length, `${owner}: credit name must be non-empty`).toBeGreaterThan(0);
  expect(
    credit.license.trim().length,
    `${owner}/${credit.name}: license must be non-empty`,
  ).toBeGreaterThan(0);
  const files = credit.licenseFiles ?? [];
  const hasInline = Boolean(credit.licenseText?.trim());
  expect(
    files.length > 0 || hasInline,
    `${owner}/${credit.name}: credit must supply licenseFiles or licenseText`,
  ).toBe(true);

  for (const rel of files) {
    const abs = path.join(REPO_ROOT, rel);
    expect(fs.existsSync(abs), `${owner}/${credit.name}: missing license file ${rel}`).toBe(true);
    const stat = fs.statSync(abs);
    expect(
      stat.isFile() && stat.size > 0,
      `${owner}/${credit.name}: empty license file ${rel}`,
    ).toBe(true);
  }

  if (COPYLEFT_RE.test(credit.license)) {
    expect(
      Boolean(credit.url || credit.sourceUrl),
      `${owner}/${credit.name}: ${credit.license} credit must include a source/project URL`,
    ).toBe(true);
  }

  // If an Apache-2.0 vendor directory ships a NOTICE file, it must be included.
  if (/\bApache-2\.0\b/i.test(credit.license)) {
    const dirs = new Set(
      files.filter((f) => f.startsWith("vendor/")).map((f) => f.split("/").slice(0, 2).join("/")),
    );
    for (const dir of dirs) {
      const noticePath = `${dir}/NOTICE`;
      if (fs.existsSync(path.join(REPO_ROOT, noticePath))) {
        expect(
          files.includes(noticePath),
          `${owner}/${credit.name}: Apache-2.0 vendor ${dir} has NOTICE that must be credited`,
        ).toBe(true);
      }
    }
  }
}

test("every entry in CREDITS has valid license files and required compliance fields", () => {
  for (const [key, credit] of Object.entries(CREDITS)) {
    verifyCredit(`CREDITS.${key}`, credit);
  }
});

test("every credit a shipped Wrench app gives is as complete as a native app's", () => {
  for (const [id, manifest] of Object.entries(TEST_APP_TABLE)) {
    if (Object.hasOwn(APP_TABLE, id)) continue;
    for (const credit of manifest.credits ?? []) verifyCredit(id, credit);
  }
});

test("every app manifest credit in APP_TABLE has valid license files and compliance fields", () => {
  let creditedApps = 0;
  for (const [id, manifest] of Object.entries(APP_TABLE)) {
    if (!manifest.credits?.length) continue;
    creditedApps++;
    for (const credit of manifest.credits) {
      verifyCredit(`apps/${id}`, credit);
    }
  }
  expect(creditedApps).toBeGreaterThanOrEqual(30);
});
