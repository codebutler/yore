import { describe, expect, test } from "bun:test";
import { parseIrcLine, formatIrcLine, encodeIrcLine, createLineBuffer } from "./framing.ts";

describe("irc framing", () => {
  test("parses PRIVMSG with trailing", () => {
    const m = parseIrcLine(":alice!a@b PRIVMSG #lobby :hello world");
    expect(m.prefix).toBe("alice!a@b");
    expect(m.command).toBe("PRIVMSG");
    expect(m.params).toEqual(["#lobby", "hello world"]);
  });

  test("forces a trailing PRIVMSG body even when it has one word", () => {
    const prefix = "alice!alice@buzz.internal";
    expect(formatIrcLine("PRIVMSG", ["#lobby", "hello"], prefix, true)).toBe(
      ":alice!alice@buzz.internal PRIVMSG #lobby :hello",
    );
    expect(
      new TextDecoder().decode(encodeIrcLine("PRIVMSG", ["#lobby", "hello"], prefix, true)),
    ).toBe(":alice!alice@buzz.internal PRIVMSG #lobby :hello\r\n");
    expect(formatIrcLine("JOIN", ["#lobby"], prefix)).toBe(
      ":alice!alice@buzz.internal JOIN #lobby",
    );
  });

  test("formats with trailing space param", () => {
    expect(formatIrcLine("PRIVMSG", ["#x", "hi there"])).toBe("PRIVMSG #x :hi there");
  });

  test("line buffer splits CRLF", () => {
    const lines: string[] = [];
    const b = createLineBuffer((l) => lines.push(l));
    b.push(new TextEncoder().encode("PING :x\r\nNICK bob\r\n"));
    expect(lines).toEqual(["PING :x", "NICK bob"]);
  });
});
