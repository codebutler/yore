import { expect, test } from "bun:test";
import {
  countLabel,
  fmtBytes,
  fmtSpeed,
  fmtTime,
  formatWireLink,
  parseWireLink,
  statusLabel,
} from "./wire-model.ts";

test("fmtBytes", () => {
  expect(fmtBytes(0)).toBe("0 B");
  expect(fmtBytes(407)).toBe("407 B");
  expect(fmtBytes(1024)).toBe("1.0 KB");
  expect(fmtBytes(1536)).toBe("1.5 KB");
  expect(fmtBytes(16 * 1024 * 1024)).toBe("16 MB");
});

test("fmtTime", () => {
  expect(fmtTime(0)).toBe("");
  expect(fmtTime(65)).toBe("1:05");
  expect(fmtTime(9)).toBe("0:09");
  expect(fmtTime(Infinity)).toBe("");
});

test("fmtSpeed", () => {
  expect(fmtSpeed(0)).toBe("");
  expect(fmtSpeed(2048)).toBe("2.0 KB/s");
});

test("statusLabel", () => {
  expect(statusLabel("queued", 3)).toBe("Queued #3");
  expect(statusLabel("queued")).toBe("Queued");
  expect(statusLabel("transferring")).toBe("Transferring");
  expect(statusLabel("failed", 0, "EHASH")).toBe("Failed (EHASH)");
  expect(statusLabel("complete")).toBe("Complete");
  expect(statusLabel("complete", 0, "", "size")).toBe("Size checked");
  expect(statusLabel("complete", 0, "", null)).toBe("Not checked");
});

test("wire link round-trip", () => {
  const pk = "ab12";
  const path = "/Home/Shared/My File (1).mp3";
  const url = formatWireLink(pk, path);
  const parsed = parseWireLink(url);
  expect(parsed).toEqual({ pubkey: pk, path });
  expect(parseWireLink("not-a-wire-url")).toBeNull();
  expect(parseWireLink("")).toBeNull();
});

test("countLabel", () => {
  expect(countLabel(0, "result")).toBe("0 results");
  expect(countLabel(1, "result")).toBe("1 result");
  expect(countLabel(2, "contact")).toBe("2 contacts");
});
