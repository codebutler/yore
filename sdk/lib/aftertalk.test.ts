import { expect, test } from "bun:test";
import {
  DEFAULT_AFTERTALK_BASE_URL,
  aftertalkSavePath,
  resolveAfterTalkBaseUrl,
} from "./aftertalk.ts";

test("resolveAfterTalkBaseUrl uses default GitHub Pages URL and honors ?base= override", () => {
  expect(resolveAfterTalkBaseUrl()).toBe(DEFAULT_AFTERTALK_BASE_URL);
  expect(resolveAfterTalkBaseUrl("aftertalk://app")).toBe(DEFAULT_AFTERTALK_BASE_URL);
  expect(resolveAfterTalkBaseUrl("aftertalk://app?base=http://127.0.0.1:9000/demo")).toBe(
    "http://127.0.0.1:9000/demo/",
  );
  expect(resolveAfterTalkBaseUrl("aftertalk://app?base=javascript:alert(1)")).toBe(
    DEFAULT_AFTERTALK_BASE_URL,
  );
});

test("aftertalkSavePath rejects traversal and normalizes relative paths", () => {
  expect(aftertalkSavePath("")).toBeNull();
  expect(aftertalkSavePath("../escape")).toBeNull();
  expect(aftertalkSavePath("foo/../bar")).toBeNull();
  expect(aftertalkSavePath(".config/aftertalk/prefs.plist", "/Library/aftertalk")).toBe(
    "/Library/aftertalk/.config/aftertalk/prefs.plist",
  );
});
