import { describe, test, expect, beforeEach } from "bun:test";
import {
  ircChannelJoin,
  ircChannelPart,
  ircChannelNicks,
  ircChannelPrivmsg,
  ircChannelAnnounceJoin,
  resetIrcChannelsForTests,
  type IrcChannelMember,
} from "./channels.ts";

function mockMember(nick: string) {
  const lines: string[] = [];
  const member: IrcChannelMember = {
    nick,
    write(cmd, params, prefix) {
      lines.push([prefix || "", cmd, ...params].join(" "));
    },
  };
  return { member, lines };
}

describe("irc channels fan-out", () => {
  beforeEach(() => resetIrcChannelsForTests());

  test("PRIVMSG reaches other members, not the sender", () => {
    const a = mockMember("ComicGuest");
    const b = mockMember("HostBot");
    ircChannelJoin("lobby", a.member);
    ircChannelJoin("lobby", b.member);
    ircChannelPrivmsg("lobby", a.member, "hello");
    expect(a.lines).toEqual([]);
    expect(b.lines.some((l) => l.includes("PRIVMSG") && l.includes("hello"))).toBe(true);
    expect(b.lines.some((l) => l.includes("ComicGuest"))).toBe(true);
  });

  test("NAMES lists all IRC nicks in the channel", () => {
    const a = mockMember("ComicGuest");
    const b = mockMember("HostBot");
    ircChannelJoin("lobby", a.member);
    ircChannelJoin("#lobby", b.member);
    expect(ircChannelNicks("lobby").sort()).toEqual(["ComicGuest", "HostBot"]);
  });

  test("JOIN announce goes to peers", () => {
    const a = mockMember("ComicGuest");
    const b = mockMember("HostBot");
    ircChannelJoin("lobby", a.member);
    ircChannelJoin("lobby", b.member);
    ircChannelAnnounceJoin("lobby", b.member);
    expect(a.lines.some((l) => l.includes("JOIN") && l.includes("HostBot"))).toBe(true);
  });

  test("PART removes nick from the channel", () => {
    const a = mockMember("ComicGuest");
    ircChannelJoin("lobby", a.member);
    ircChannelPart("lobby", a.member);
    expect(ircChannelNicks("lobby")).toEqual([]);
  });
});
