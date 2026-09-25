import { describe, expect, test } from "bun:test";
import { WRONG_VERSION } from "../../../sdk/wren/runtime/project-model.ts";
import { trashedDraftsNotice } from "./draft-recovery.ts";

describe("trashedDraftsNotice", () => {
  test("one draft from an older version", () => {
    expect(trashedDraftsNotice([WRONG_VERSION])).toBe(
      "A draft from an older version of Wrench couldn't be opened and was moved to the Trash.",
    );
  });

  test("several drafts are one notice", () => {
    expect(trashedDraftsNotice([WRONG_VERSION, WRONG_VERSION])).toBe(
      "2 drafts from an older version of Wrench couldn't be opened and were moved to the Trash.",
    );
  });

  test("a draft that failed for another reason does not blame the version", () => {
    expect(trashedDraftsNotice(["Unexpected token"])).toBe(
      "A draft couldn't be opened and was moved to the Trash.",
    );
    expect(trashedDraftsNotice([WRONG_VERSION, "Unexpected token"])).toBe(
      "2 drafts couldn't be opened and were moved to the Trash.",
    );
  });
});
