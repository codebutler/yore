import { expect, test } from "bun:test";
import { buildGuestCtlSeams } from "./guest-services.ts";
import { lastCopiedText, rememberCopied } from "../../clipboard/internal/clipboard.ts";

test("guest clipboard reads the current desktop mirror without a module-loading turn", () => {
  const previous = lastCopiedText();
  try {
    const seams = buildGuestCtlSeams();
    rememberCopied("first desktop copy");
    expect(seams.getClipboard()).toBe("first desktop copy");
    rememberCopied("second desktop copy");
    expect(seams.getClipboard()).toBe("second desktop copy");
  } finally {
    rememberCopied(previous);
  }
});

test("guest /Ctl CAGET seam returns the local CA PEM certificate", async () => {
  const seams = buildGuestCtlSeams();
  expect(typeof seams.getCaCert).toBe("function");
  const pem = await seams.getCaCert?.();
  expect(typeof pem).toBe("string");
  expect(String(pem)).toContain("-----BEGIN CERTIFICATE-----");
  expect(String(pem)).toContain("-----END CERTIFICATE-----");
});
