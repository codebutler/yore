// channels.ts — in-process IRC channel membership for the Buzz IRC facade.
// Multiple Wine/hostConnect clients share one host identity, so the Buzz
// chat-bridge self-echo filter would hide peer PRIVMSGs. Fan-out here by nick.

export type IrcChannelMember = {
  nick: string;
  /** Write one IRC message to this connection. */
  write: (cmd: string, params: string[], prefix?: string) => void;
};

const members = new Map<string, Set<IrcChannelMember>>();

export function ircChannelJoin(slug: string, member: IrcChannelMember): void {
  const s = slug.replace(/^#/, "").toLowerCase();
  let set = members.get(s);
  if (!set) {
    set = new Set();
    members.set(s, set);
  }
  set.add(member);
}

export function ircChannelPart(slug: string, member: IrcChannelMember): void {
  const s = slug.replace(/^#/, "").toLowerCase();
  const set = members.get(s);
  if (!set) return;
  set.delete(member);
  if (set.size === 0) members.delete(s);
}

export function ircChannelNicks(slug: string): string[] {
  const s = slug.replace(/^#/, "").toLowerCase();
  return [...(members.get(s) || [])].map((m) => m.nick);
}

/** Deliver a channel PRIVMSG to every member except the sender. */
export function ircChannelPrivmsg(
  slug: string,
  from: IrcChannelMember,
  text: string,
  action = false,
): void {
  const s = slug.replace(/^#/, "").toLowerCase();
  const chan = s.startsWith("#") ? s : "#" + s;
  const body = action ? `\x01ACTION ${text}\x01` : text;
  const prefix = `${from.nick}!${from.nick}@buzz.internal`;
  const set = members.get(s) || new Set();
  let delivered = 0;
  for (const m of set) {
    if (m === from) continue;
    m.write("PRIVMSG", [chan.startsWith("#") ? chan : "#" + s, body], prefix);
    delivered++;
  }
  try {
    if (globalThis.localStorage?.getItem("cb.buzz.ircDebug") === "1") {
      console.log(
        "[buzz-irc] fanout PRIVMSG",
        "#" + s,
        "from",
        from.nick,
        "members",
        set.size,
        "delivered",
        delivered,
        body.slice(0, 60),
      );
    }
  } catch {
    /* */
  }
}

/** Notify other members that `from` joined (for NAMES freshness). */
export function ircChannelAnnounceJoin(slug: string, from: IrcChannelMember): void {
  const s = slug.replace(/^#/, "").toLowerCase();
  const chan = "#" + s;
  const prefix = `${from.nick}!${from.nick}@buzz.internal`;
  for (const m of members.get(s) || []) {
    if (m === from) continue;
    m.write("JOIN", [chan], prefix);
  }
}

export function resetIrcChannelsForTests(): void {
  members.clear();
}
