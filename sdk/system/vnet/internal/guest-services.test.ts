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
