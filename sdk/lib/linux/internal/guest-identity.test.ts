import { expect, test } from "bun:test";
import { unixHostName, unixUserName } from "./guest-identity.ts";

test.each([
  ["Eric Butler", "eric-butler"],
  ["Ünïcode", "unicode"],
  ["root", "user"],
  ["daemon", "user"],
  ["bin", "user"],
  ["sys", "user"],
  ["nobody", "user"],
  ["Mail", "user"],
  ["Games", "user"],
  ["www-data", "user"],
  ["Staff", "user"],
  ["", "user"],
  ["9lives", "u9lives"],
  ["a".repeat(40), "a".repeat(32)],
  ["a".repeat(31) + " b", "a".repeat(31)],
])("derives Unix username from %j", (input, expected) => {
  expect(unixUserName(input)).toBe(expected);
});

test.each([
  ["Eric's Yore", "erics-yore"],
  ["", "yore"],
])("derives Unix hostname from %j", (input, expected) => {
  expect(unixHostName(input)).toBe(expected);
});
