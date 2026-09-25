import { describe, expect, test } from "bun:test";
import { isOscarHijackName, OSCAR_HIJACK_HOSTS } from "./oscar-hosts.ts";

describe("oscar-hosts", () => {
  test("hijacks login.oscar.aol.com (Mac AIM 4 path)", () => {
    expect(isOscarHijackName("login.oscar.aol.com")).toBe(true);
    expect(isOscarHijackName("LOGIN.OSCAR.AOL.COM.")).toBe(true);
  });

  test("does not hijack unrelated names", () => {
    expect(isOscarHijackName("example.com")).toBe(false);
    expect(isOscarHijackName("aim.buzz.internal")).toBe(false);
  });

  test("table includes bos + chat companions", () => {
    expect(OSCAR_HIJACK_HOSTS).toContain("bos.oscar.aol.com");
    expect(OSCAR_HIJACK_HOSTS).toContain("chat.oscar.aol.com");
  });
});
