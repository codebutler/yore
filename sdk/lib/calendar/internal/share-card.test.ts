import { expect, test } from "bun:test";
import { bindShareKeeping } from "../../../system/sync/internal/keeping.ts";
import { joinedText } from "./share-card.ts";

test("an added calendar says so when nothing keeps it in step", () => {
  const release = bindShareKeeping({ keeps: false });
  expect(joinedText("added")).toBe(
    "Calendar added. Changes made by others do not arrive on this computer yet.",
  );
  release();
  const kept = bindShareKeeping({ keeps: true });
  expect(joinedText("added")).toBe("Calendar added.");
  kept();
});
