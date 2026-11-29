import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../../../std/json-value.ts";
import { migrateLegacyBuzzPrefs, type BuzzPrefsTarget } from "./legacy-buzz-prefs.ts";

function memoryPrefs(seed: Record<string, JsonValue> = {}) {
  const values = new Map(Object.entries(seed).map(([k, v]) => [`buzz.${k}`, v]));
  const target: BuzzPrefsTarget = {
    get: (app, key) => values.get(`${app}.${key}`) ?? null,
    set: (app, key, value) => void values.set(`${app}.${key}`, value),
  };
  return { target, values };
}

describe("migrateLegacyBuzzPrefs", () => {
  test("moves a user's saved Buzz settings into Prefs and drops them from the record", () => {
    const { target, values } = memoryPrefs();
    const rest = migrateLegacyBuzzPrefs(
      {
        soundsEnabled: false,
        sendReadReceipts: true,
        shareActivity: false,
        awayMessage: "Out to lunch",
        scriptAppPermissions: { calc: "always" },
      },
      target,
    );
    expect(Object.fromEntries(values)).toEqual({
      "buzz.soundsEnabled": false,
      "buzz.sendReadReceipts": true,
      "buzz.shareActivity": false,
      "buzz.awayMessage": "Out to lunch",
    });
    expect(rest).toEqual({ scriptAppPermissions: { calc: "always" } });
  });

  test("a value already in Prefs wins", () => {
    const { target, values } = memoryPrefs({ soundsEnabled: true });
    migrateLegacyBuzzPrefs({ soundsEnabled: false }, target);
    expect(values.get("buzz.soundsEnabled")).toBe(true);
  });

  test("runs once: a record without the keys needs no rewrite", () => {
    const { target, values } = memoryPrefs();
    const first = migrateLegacyBuzzPrefs({ awayMessage: "brb", other: true }, target);
    expect(first).toEqual({ other: true });
    expect(
      migrateLegacyBuzzPrefs(
        requireFixture(first, "legacy-buzz-prefs.test.ts:46: expected first"),
        target,
      ),
    ).toBeNull();
    expect(migrateLegacyBuzzPrefs(undefined, target)).toBeNull();
    expect(values.get("buzz.awayMessage")).toBe("brb");
  });

  test("drops a malformed value instead of copying it", () => {
    const { target, values } = memoryPrefs();
    expect(migrateLegacyBuzzPrefs({ shareActivity: { bad: 1 } }, target)).toEqual({});
    expect(values.size).toBe(0);
  });
});
