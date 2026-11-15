import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// nicks.ts — map Buzz roster screen names ↔ IRC/OSCAR nicks.
// Pure helpers + a small mutable registry for a proxy session.

import type { RosterEntry } from "../../presence.ts";

const SUFFIX_RE = /#([0-9a-f]{4})$/i;

/** IRC-safe nick from a screen name (alphanumeric + _[]{}|`). */
export function sanitizeNick(name: string): string {
  let s = (name || "").trim().replace(/[^A-Za-z0-9_\-[\]{}|`]/g, "");
  if (!s) s = "user";
  if (/^[0-9-]/.test(s)) s = "_" + s;
  return s.slice(0, 30);
}

export function pubkeySuffix(pubkey: string): string {
  const hex = (pubkey || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  return hex.slice(-4) || "0000";
}

export interface NickEntry {
  nick: string;
  pubkey: string;
  screenName: string;
}

/**
 * Build a collision-safe nick map from the current roster.
 * Unique screen names keep their sanitized form; collisions get #abcd.
 */
export function buildNickMap(roster: RosterEntry[], selfPubkey?: string): Map<string, NickEntry> {
  const byNick = new Map<string, NickEntry>();
  const used = new Map<string, string[]>(); // base → pubkeys

  for (const r of roster) {
    if (!r.pubkey || r.pubkey === selfPubkey) continue;
    const base = sanitizeNick(r.screenName || r.pubkey.slice(0, 8));
    const list = used.get(base) || [];
    list.push(r.pubkey);
    used.set(base, list);
  }

  for (const r of roster) {
    if (!r.pubkey || r.pubkey === selfPubkey) continue;
    const base = sanitizeNick(r.screenName || r.pubkey.slice(0, 8));
    const list = used.get(base) || [];
    const nick = list.length > 1 ? `${base}#${pubkeySuffix(r.pubkey)}` : base;
    byNick.set(nick.toLowerCase(), {
      nick,
      pubkey: r.pubkey,
      screenName: r.screenName || nick,
    });
  }
  return byNick;
}

/** Resolve a guest-typed nick to a pubkey using the map (+ optional #abcd). */
export function resolveNick(map: Map<string, NickEntry>, nick: string): NickEntry | null {
  const raw = (nick || "").trim();
  if (!raw) return null;
  const hit = map.get(raw.toLowerCase());
  if (hit) return hit;
  const m = SUFFIX_RE.exec(raw);
  if (m) {
    const suf = checkedInvariant(m[1], "required m[1]").toLowerCase();
    for (const e of map.values()) {
      if (pubkeySuffix(e.pubkey) === suf) return e;
    }
  }
  return null;
}

/** IRC channel name from a Buzz room slug. */
export function channelForSlug(slug: string): string {
  const s = (slug || "").replace(/^#/, "").toLowerCase();
  return "#" + s;
}

export function slugFromChannel(chan: string): string {
  return (chan || "").replace(/^#/, "").toLowerCase();
}
