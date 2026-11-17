import { expect, test } from "bun:test";
import { pdfFromText } from "./pdf-export.ts";

test("the host text exporter preserves selectable text and paginates long documents", async () => {
  const text = Array.from({ length: 100 }, (_, index) => `Line ${String(index + 1)}`).join("\n");
  const blob = await pdfFromText(text);
  expect(blob.type).toBe("application/pdf");
  const pdf = await blob.text();
  expect(pdf.startsWith("%PDF-")).toBe(true);
  expect(pdf).toContain("(Line 1) Tj");
  expect(pdf).toContain("(Line 100) Tj");
  expect(pdf.match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1);
  expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
});
