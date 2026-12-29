// Saved-decision keys: app control, and programs acting as the user.

import { describe, expect, test } from "bun:test";
import {
  askingKey,
  decisionSubject,
  emulatedKey,
  programActionKey,
  PROGRAM_ACTIONS,
  scriptRunKey,
} from "./permissions.ts";

describe("decisionSubject", () => {
  test("an app id is app control", () => {
    expect(decisionSubject("mail")).toEqual({ kind: "app", appId: "mail" });
  });

  test("an action key names its program's folder and title", () => {
    const key = programActionKey("chat", { path: "/Home/Documents/Wrench", title: "Lounge" });
    expect(key).toBe("chat:/Home/Documents/Wrench/Lounge");
    expect(decisionSubject(key)).toEqual({
      kind: "program",
      action: "chat",
      path: "/Home/Documents/Wrench",
      title: "Lounge",
    });
  });

  test("a title-only key (saved before programs needed a file) still reads", () => {
    expect(decisionSubject("nostr-dms:Form1")).toEqual({
      kind: "program",
      action: "nostr-dms",
      path: "",
      title: "Form1",
    });
  });

  test("a script that may run is known by its text; its name is only shown", () => {
    const digest = "0f".repeat(32);
    expect(decisionSubject(scriptRunKey(digest, "Sort / 50%"))).toEqual({
      kind: "script",
      digest,
      name: "Sort / 50%",
    });
  });

  test("an emulated program is known by its content, and by what it may have", () => {
    const digest = "0f".repeat(32);
    for (const access of ["own", "files"] as const)
      expect(decisionSubject(emulatedKey(access, digest, "Paint / 95"))).toEqual({
        kind: "emulated",
        access,
        digest,
        name: "Paint / 95",
      });
  });

  test("a program that asks no more is known by the portal's name for it", () => {
    expect(decisionSubject(askingKey("org.example.Meet", "Meet / Pro"))).toEqual({
      kind: "asking",
      app: "org.example.Meet",
      name: "Meet / Pro",
    });
  });

  test("an unknown prefix is not an action", () => {
    expect(decisionSubject("weird:thing")).toEqual({ kind: "app", appId: "weird:thing" });
  });

  test("every action words its prompt", () => {
    for (const { title, doing } of Object.values(PROGRAM_ACTIONS)) {
      expect(title.length).toBeGreaterThan(0);
      expect(doing.length).toBeGreaterThan(0);
    }
  });
});
