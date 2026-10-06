import { describe, expect, test } from "bun:test";
import { missingBuzzImport } from "./prelude.ts";
import { SEED_SCRIPTS } from "./seed.ts";

describe("missingBuzzImport", () => {
  test("a script that imports what it uses is fine", () => {
    for (const source of Object.values(SEED_SCRIPTS)) expect(missingBuzzImport(source)).toBeNull();
    expect(missingBuzzImport('System.print("Chat.on is in a string")')).toBeNull();
  });

  test("a script that does not is told the line to add", () => {
    expect(missingBuzzImport('Chat.on("text") {\n  Sys.beep()\n}\n')).toBe(
      'This script uses Chat, Sys without importing it. Add this line at the top:\n  import "buzz" for Chat, Sys',
    );
    expect(
      missingBuzzImport('import "buzz" for Chat\nChat.on("text") { Storage.set("k", 1) }'),
    ).toBe(
      'This script uses Storage without importing it. Add this line at the top:\n  import "buzz" for Chat, Storage',
    );
  });
});
