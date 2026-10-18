import { expect, test } from "bun:test";
import {
  canPickHostDirectory,
  pickHostDirectory,
  rememberedHostDirectories,
} from "./host-directory.ts";

test("host-directory capability is inert without a selected host", async () => {
  expect(canPickHostDirectory()).toBe(false);
  expect(await rememberedHostDirectories()).toEqual([]);
  expect(pickHostDirectory()).rejects.toThrow("Host folders are unavailable");
});
