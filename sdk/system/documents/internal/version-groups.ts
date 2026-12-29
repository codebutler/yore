// A file's saved history, grouped for people: named versions pinned on top,
// then one group per session — "Tue 2:10–3:05 PM · Wrench · 14 saves" —
// newest first, each showing where it started and where it ended (or all
// of its versions when expanded). Shared by the document History panel
// (document-history.ts) and Filer's Version History dialog
// (shell/file-manager/version-history.ts), so both read the same way.
//
// Pure: plain rows in (the Files API's version and session lists), plain
// values out; the clock and the app lookup are injected. Headless,
// bun-tested (version-groups.test.ts).

import { timeText } from "../../time-format.ts";

/** A version as the Files API lists it. */
export interface VersionInput {
  vid: number;
  ts: number;
  size: number;
  session?: string | null;
  reason?: string;
  label?: string | null;
}

/** A session as the Files API lists it. */
export interface SessionInput {
  sid: string;
  app: string;
  implicit: boolean;
  startedAt: number;
  endedAt: number | null;
  lastWriteAt: number | null;
  writes: number;
  openVid: number | null;
  closeVid: number | null;
  participants: ReadonlyArray<{ name: string; pubkey?: string | null }>;
}

/** An app's name and icon (a pixelarticon name, no `px-`). */
export interface AppFace {
  name: string;
  icon?: string;
}

export interface SavedVersionView {
  vid: number;
  ts: number;
  size: number;
  /** Its user-given name, if any. */
  name: string | null;
  /** "2:14 PM", or "Tue 2:14 PM" when not today. */
  when: string;
  /** Where it sits in its session: its start, its end, or in between. */
  role: "start" | "end" | "step";
  reason: string;
}

export interface SessionGroupView {
  sid: string;
  app: string;
  appName: string;
  appIcon?: string;
  /** "Tue 2:10–3:05 PM". */
  range: string;
  /** "14 saves", "opened", "3 saves · with Ada". */
  summary: string;
  open: boolean;
  /** The version holding the file as the session found it. */
  startVid: number | null;
  /** Its versions, oldest first — its start, what it produced, its end. */
  versions: SavedVersionView[];
  /** The collapsed view: start, named ones, end. */
  collapsed: SavedVersionView[];
}

export interface HistoryGroups {
  named: SavedVersionView[];
  sessions: SessionGroupView[];
  /** Versions no session claims (kept before sessions existed), newest first. */
  loose: SavedVersionView[];
}

const DAY = 24 * 60 * 60 * 1000;

function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() &&
    x.getMonth() === y.getMonth() &&
    x.getDate() === y.getDate()
  );
}

/** "Today", "Yesterday", "Tue", "Sep 3", "Sep 3, 2025". */
export function dayLabel(ts: number, now: number, locale?: string): string {
  if (sameDay(ts, now)) return "Today";
  if (sameDay(ts, now - DAY)) return "Yesterday";
  const d = new Date(ts);
  if (now - ts < 6 * DAY && ts < now) return d.toLocaleDateString(locale, { weekday: "short" });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** "2:10 PM". */
export function timeLabel(ts: number, locale?: string): string {
  if (locale === undefined) return timeText(ts);
  return new Date(ts).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** "2:10–3:05 PM" (today), "Tue 2:10 PM – now", "Mon 11:40 PM – Tue 1:05 AM". */
export function sessionRange(
  start: number,
  end: number | null,
  now: number,
  locale?: string,
): string {
  // Today goes without saying; other days lead with theirs.
  const on = (ts: number) => (sameDay(ts, now) ? "" : `${dayLabel(ts, now, locale)} `);
  if (end === null) return `${on(start)}${timeLabel(start, locale)} – now`;
  if (!sameDay(start, end)) {
    return `${on(start)}${timeLabel(start, locale)} – ${on(end)}${timeLabel(end, locale)}`;
  }
  const a = timeLabel(start, locale);
  const b = timeLabel(end, locale);
  if (a === b) return `${on(start)}${a}`;
  // "2:10 PM–3:05 PM" reads as "2:10–3:05 PM" when both share the period.
  const pa = a.match(/\s?([AaPp]\.?[Mm]\.?)$/);
  const pb = b.match(/\s?([AaPp]\.?[Mm]\.?)$/);
  if (pa && pb && pa[1] === pb[1]) return `${on(start)}${a.slice(0, -pa[0].length)}–${b}`;
  return `${on(start)}${a}–${b}`;
}

/** "14 saves", "1 save", "opened"; with others: "· with Ada, Bo". */
export function sessionSummary(s: SessionInput, self?: string | null): string {
  const base = s.writes === 0 ? "opened" : `${String(s.writes)} save${s.writes === 1 ? "" : "s"}`;
  const others = s.participants
    .filter((p) => !(self && p.pubkey === self))
    .map((p) => p.name)
    .filter((n, i, all) => n && all.indexOf(n) === i);
  // A solo session lists only its user; that is not worth saying.
  if (others.length === 0 || (others.length === 1 && s.participants.length <= 1)) return base;
  return `${base} · with ${others.join(", ")}`;
}

/** The face of an app id, with the implicit sources named for people. */
export function appFace(app: string, lookup: (id: string) => AppFace | null): AppFace {
  const known = lookup(app);
  if (known) return known;
  if (app === "script") return { name: "Script", icon: "script" };
  // real-file-history.ts: a file of the computer's own, which anyone may change.
  if (app === "outside") return { name: "Another program", icon: "file" };
  if (app === "unknown") return { name: "Other", icon: "file" };
  return { name: app.charAt(0).toUpperCase() + app.slice(1), icon: "file" };
}

export function groupHistory(
  versions: readonly VersionInput[],
  sessions: readonly SessionInput[],
  opts: {
    now: number;
    apps: (id: string) => AppFace | null;
    /** This user's pubkey — left out of "with …". */
    self?: string | null;
    locale?: string;
  },
): HistoryGroups {
  const { now, locale } = opts;
  const byVid = new Map(versions.map((v) => [v.vid, v]));
  const view = (v: VersionInput, role: SavedVersionView["role"]): SavedVersionView => ({
    vid: v.vid,
    ts: v.ts,
    size: v.size,
    name: v.label || null,
    when: sameDay(v.ts, now)
      ? timeLabel(v.ts, locale)
      : `${dayLabel(v.ts, now, locale)} ${timeLabel(v.ts, locale)}`,
    role,
    reason: v.reason ?? "legacy",
  });
  const claimed = new Set<number>();
  const groups: SessionGroupView[] = [];
  for (const s of sessions) {
    const mine = new Map<number, SavedVersionView>();
    const start = s.openVid != null ? byVid.get(s.openVid) : undefined;
    const end = s.closeVid != null ? byVid.get(s.closeVid) : undefined;
    if (start) mine.set(start.vid, view(start, "start"));
    for (const v of versions) {
      if (v.session === s.sid && !mine.has(v.vid)) mine.set(v.vid, view(v, "step"));
    }
    if (end && end.vid !== start?.vid) mine.set(end.vid, view(end, "end"));
    // A session that kept nothing (an implicit one whose versions were all
    // thinned away) is not worth a group.
    if (mine.size === 0) continue;
    for (const vid of mine.keys()) claimed.add(vid);
    const list = [...mine.values()].sort((a, b) => {
      const rank = (r: SavedVersionView) => (r.role === "start" ? 0 : r.role === "end" ? 2 : 1);
      return rank(a) - rank(b) || a.ts - b.ts || a.vid - b.vid;
    });
    const face = appFace(s.app, opts.apps);
    // An implicit session (a script, Filer) has no window to close: it ends
    // at its last write, whether or not a sweep has marked it yet.
    const endAt = s.endedAt ?? (s.implicit ? (s.lastWriteAt ?? s.startedAt) : null);
    groups.push({
      sid: s.sid,
      app: s.app,
      appName: face.name,
      appIcon: face.icon,
      range: sessionRange(s.startedAt, endAt, now, locale),
      summary: sessionSummary(s, opts.self),
      open: endAt === null,
      startVid: start ? start.vid : null,
      versions: list,
      collapsed: list.filter((v) => v.role !== "step" || v.name),
    });
  }
  groups.sort((a, b) => {
    const sa = sessions.find((s) => s.sid === a.sid);
    const sb = sessions.find((s) => s.sid === b.sid);
    if (!sa || !sb) throw new Error("Version group has no source session");
    return sb.startedAt - sa.startedAt;
  });
  const named = versions
    .filter((v) => v.label)
    .map((v) => view(v, "step"))
    .sort((a, b) => b.ts - a.ts || b.vid - a.vid);
  const loose = versions
    .filter((v) => !claimed.has(v.vid) && !v.label)
    .map((v) => view(v, "step"))
    .sort((a, b) => b.ts - a.ts || b.vid - a.vid);
  return { named, sessions: groups, loose };
}
