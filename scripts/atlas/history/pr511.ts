// PR-511: the FHWA Interstate construction-status records as NBER keyed them
// (roads{1,2,3}_final.csv and routelog.csv), reduced to one opening year and
// one construction-start year per segment. There is no geometry here: a
// segment is a state, a route, a start milepost and a length, in hundredths of
// a mile. Placing it on a line is Task 6.
//
// The cleaning is the source's own, `form500-cons.do` (NBER, Aug 2005), and
// nothing else: §2 (fix the variables), §3 (the milepost table below), §4 (drop
// repeated segments) and the `d_open` block. §5 (fill gaps) and the per-mile
// breakup are not done; a gap is simply not drawn. Pure and headless.
//
// Columns (no header): sh i rte seo st mpost seg check c stgp date1..date9,
// `.` or empty = blank. The nine dates are, in order (the do-file's names):
// d_stgp, d_3to1, d_2to1, d_3to2, d_4to3, d_4, d_5to43, d_5to41, d_6, each a
// month-year number whose last two digits are the year.

export interface Pr511Segment {
  state: number;
  /** The route code ("95", "395", "35E"); the raw `rte` text when it is unplaced. */
  route: string;
  startHundredths: number;
  lengthHundredths: number;
  /** The year the segment opened to traffic, or null (not open, or no date). */
  open: number | null;
  /** The year construction began, when that is earlier than opening. */
  building: number | null;
  /** The source row, verbatim, for the build report. */
  row: string;
}

export interface Pr511Result {
  segments: Pr511Segment[];
  malformed: { file: string; line: number; fields: number }[];
  unparsedRoute: Pr511Segment[];
  badDates: { row: string; field: number; value: string }[];
  /** Segments dropped as repeats (a later improvement of the same miles). */
  repeated: number;
}

export interface MpostFix {
  state: number;
  route: string;
  when: { above?: number; atLeast?: number; stgp?: string } | null;
  shift: number;
}

/**
 * The do-file's §3 table, line for line and in its order (each line sees the
 * mileposts the earlier ones left). Dual-numbered routes whose mileposts
 * continue the master route, overlaps, and miles never built; the source found
 * each by checking that route against its own map.
 */
export const MPOST_FIXES: readonly MpostFix[] = [
  { state: 27, route: "35E", when: null, shift: -8827 },
  { state: 48, route: "35W", when: null, shift: -37051 },
  { state: 48, route: "35E", when: null, shift: -37051 },
  { state: 48, route: "27", when: null, shift: -30121 },
  { state: 1, route: "20", when: null, shift: 13010 },
  { state: 6, route: "80", when: null, shift: -530 },
  { state: 18, route: "465", when: { above: 503 }, shift: -10139 },
  { state: 18, route: "465", when: { atLeast: 14482 }, shift: -557 },
  { state: 20, route: "435", when: { atLeast: 7580 }, shift: -5546 },
  { state: 27, route: "494", when: { above: 2800 }, shift: -3016 },
  { state: 28, route: "20", when: { above: 4400 }, shift: 2520 },
  { state: 29, route: "29", when: null, shift: 550 },
  { state: 29, route: "64", when: null, shift: -1110 },
  { state: 34, route: "76", when: null, shift: -2800 },
  { state: 39, route: "70", when: { above: 10121 }, shift: -609 },
  { state: 39, route: "271", when: { above: 2070 }, shift: 584 },
  { state: 39, route: "275", when: { above: 1000 }, shift: 345 },
  { state: 39, route: "90", when: null, shift: 14280 },
  { state: 41, route: "84", when: { atLeast: 1007 }, shift: -232 },
  { state: 42, route: "79", when: { above: 6769 }, shift: -555 },
  { state: 45, route: "526", when: { stgp: "1B1F" }, shift: 898 },
  { state: 47, route: "65", when: { above: 8250 }, shift: 100 },
  { state: 48, route: "44", when: null, shift: -20000 },
  { state: 49, route: "80", when: { above: 12050 }, shift: 331 },
  { state: 49, route: "84", when: { above: 4100 }, shift: 3598 },
  { state: 47, route: "75", when: { above: 8400 }, shift: 1960 },
  { state: 51, route: "64", when: { above: 5600 }, shift: 3040 },
  { state: 51, route: "77", when: { above: 3200 }, shift: 880 },
  { state: 42, route: "70", when: { above: 5864 }, shift: 8722 },
];

/** The do-file's §2 typo table for the status group, verbatim. */
export const STGP_FIXES: Readonly<Record<string, string>> = {
  "2A1P": "2A1F",
  "1AIF": "1A1F",
  "6BI": "6B1",
  IA3F: "1A3F",
  IAIF: "1A1F",
  BA2: "3A2",
};

/**
 * The route's code from PR-511's `rte`: the last character is a suffix digit
 * (0 = none), so "950" is "95" and "2910" is "291"; "035E" is "35E". Anything
 * else ("03SW", a non-zero suffix) is unplaced (null).
 */
export function routeCode(rte: string): string | null {
  const t = rte.trim();
  const ew = /^0*(\d+)([EW])$/.exec(t);
  if (ew) return `${String(Number(ew[1]))}${ew[2] as string}`;
  const num = /^(\d+)0$/.exec(t);
  if (!num) return null;
  const n = Number(num[1]);
  return n > 0 ? String(n) : null;
}

/** Splits one CSV line; a field may be double-quoted and hold commas. */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const FIELDS = 19;
/** Two-digit years the reports can hold (the do-file stops at 92; 1993 occurs). */
const YY_MIN = 36;
const YY_MAX = 93;

function blank(s: string): boolean {
  const t = s.trim();
  return t === "" || t === ".";
}

function intField(s: string, what: string, row: string): number {
  const t = s.trim();
  if (!/^-?\d+$/.test(t)) throw new Error(`pr511: ${what} is "${t}", not a number, in "${row}"`);
  return Number(t);
}

interface Work {
  seg: Pr511Segment;
  stgp: string;
  placed: boolean;
}

function minOf(...v: (number | null)[]): number | null {
  const x = v.filter((n): n is number => n !== null);
  return x.length ? Math.min(...x) : null;
}
function maxOf(...v: (number | null)[]): number | null {
  const x = v.filter((n): n is number => n !== null);
  return x.length ? Math.max(...x) : null;
}

function byRoute(a: Work, b: Work): number {
  if (a.seg.state !== b.seg.state) return a.seg.state - b.seg.state;
  if (a.seg.route !== b.seg.route) return a.seg.route < b.seg.route ? -1 : 1;
  return a.seg.startHundredths - b.seg.startHundredths;
}

/** The do-file's `real(intst) > 100`: a three-digit (or longer) route number. */
function isLocalRoute(route: string): boolean {
  return /^\d+$/.test(route) && Number(route) > 100;
}

function matches(fix: MpostFix, w: Work): boolean {
  const s = w.seg;
  if (s.state !== fix.state || s.route !== fix.route) return false;
  const c = fix.when;
  if (!c) return true;
  if (c.above !== undefined && !(s.startHundredths > c.above)) return false;
  if (c.atLeast !== undefined && !(s.startHundredths >= c.atLeast)) return false;
  if (c.stgp !== undefined && w.stgp !== c.stgp) return false;
  return true;
}

export function parsePr511(files: readonly { name: string; text: string }[]): Pr511Result {
  const malformed: Pr511Result["malformed"] = [];
  const unparsedRoute: Pr511Segment[] = [];
  const badDates: Pr511Result["badDates"] = [];
  const work: Work[] = [];

  for (const file of files) {
    const lines = file.text.split("\n");
    for (let li = 0; li < lines.length; li++) {
      const raw = (lines[li] as string).replace(/\r$/, "");
      if (raw.trim() === "") continue;
      const f = splitCsv(raw);
      if (f.length !== FIELDS) {
        malformed.push({ file: file.name, line: li + 1, fields: f.length });
        continue;
      }
      // An all-empty row (the do-file drops these as "completely empty
      // observations") is kept, with state 0, and reported as unplaced.
      const empty = f.every((x) => x.trim() === "");
      const state = empty ? 0 : intField(f[4] as string, "state", raw);
      const start = empty ? 0 : intField(f[5] as string, "milepost", raw);
      const length = empty ? 0 : intField(f[6] as string, "length", raw);
      const rteRaw = (f[2] as string).trim();
      const code = routeCode(rteRaw);

      const years: (number | null)[] = [];
      for (let d = 0; d < 9; d++) {
        const v = (f[10 + d] as string).trim();
        if (blank(v)) {
          years.push(null);
          continue;
        }
        const n = Number(v);
        const yy = Number.isInteger(n) ? n % 100 : NaN;
        if (!(yy >= YY_MIN && yy <= YY_MAX)) {
          badDates.push({ row: raw, field: d + 1, value: v });
          years.push(null);
          continue;
        }
        years.push(1900 + yy);
      }
      const y = (k: number): number | null => years[k] ?? null;
      const [dStgp, d3to1, d2to1, d3to2, d4to3, d5to43, d5to41, d6] = [
        y(0),
        y(1),
        y(2),
        y(3),
        y(4),
        y(6),
        y(7),
        y(8),
      ];

      let stgp = (f[9] as string).trim();
      stgp = STGP_FIXES[stgp] ?? stgp;

      // d_open (the do-file's final block).
      let open = minOf(d3to1, d2to1, d3to2);
      open ??= maxOf(d4to3, d5to43, d5to41);
      open ??= d6;
      open ??= dStgp;
      if (/^[345]/.test(stgp)) open = null;
      const start43 = minOf(d4to3, d5to43);
      const building = start43 !== null && (open === null || start43 < open) ? start43 : null;

      const seg: Pr511Segment = {
        state,
        route: code ?? rteRaw,
        startHundredths: start,
        lengthHundredths: length,
        open,
        building,
        row: raw,
      };
      if (code === null) unparsedRoute.push(seg);
      work.push({ seg, stgp, placed: code !== null });
    }
  }

  // §3: sort, rebase a local route to its own zero, then the fix table in order.
  const placed = work.filter((w) => w.placed).sort(byRoute);
  for (let i = 0; i < placed.length; ) {
    let j = i;
    const first = placed[i] as Work;
    while (
      j < placed.length &&
      (placed[j] as Work).seg.state === first.seg.state &&
      (placed[j] as Work).seg.route === first.seg.route
    )
      j++;
    if (isLocalRoute(first.seg.route)) {
      const zero = first.seg.startHundredths;
      for (let k = i; k < j; k++) (placed[k] as Work).seg.startHundredths -= zero;
    }
    i = j;
  }
  for (const fix of MPOST_FIXES)
    for (const w of placed) if (matches(fix, w)) w.seg.startHundredths += fix.shift;

  // §4: sort again, then drop repeated segments exactly as the do-file's loop.
  placed.sort(byRoute);
  const n = placed.length;
  const at = (i: number): Pr511Segment | null => (i >= 0 && i < n ? (placed[i] as Work).seg : null);
  const check0 = placed.map((w, i) => {
    const next = at(i + 1);
    if (!next || next.state !== w.seg.state || next.route !== w.seg.route) return false;
    return Math.abs(next.startHundredths - w.seg.startHundredths - w.seg.lengthHundredths) < 100;
  });
  const flag = Array.from({ length: n }, () => false);
  const nearer = (i: number, ref: number): boolean => {
    const a = at(i + 1);
    const b = at(i);
    if (!a || !b) return false;
    return Math.abs(a.startHundredths - ref) < Math.abs(b.startHundredths - ref);
  };
  for (let i = 0; i < n; i++) {
    const cur = at(i) as Pr511Segment;
    const next = at(i + 1);
    if (check0[i] || !next || next.route !== cur.route) continue;
    const ref = cur.startHundredths + cur.lengthHundredths;
    i++;
    if (ref > (at(i) as Pr511Segment).startHundredths - 50) {
      for (let r = 0; r < 5; r++) {
        if (nearer(i, ref)) {
          flag[i] = true;
          i++;
        }
      }
    }
  }
  const kept = placed.filter((_, i) => !flag[i]);
  const repeated = n - kept.length;

  // Report order is the file's: the unplaced and the placed, as read.
  const keepSet = new Set<Work>(kept);
  const segments = work.filter((w) => !w.placed || keepSet.has(w)).map((w) => w.seg);
  return { segments, malformed, unparsedRoute, badDates, repeated };
}

export interface RouteLog {
  state: number;
  route: string;
  miles: number;
}

/** routelog.csv (a header row, then statenm,statefips,intst,totmi,…): each route's total miles. */
export function parseRouteLog(text: string): RouteLog[] {
  const out: RouteLog[] = [];
  const lines = text.split("\n");
  const head = splitCsv((lines[0] ?? "").replace(/\r$/, ""));
  if (head[1] !== "statefips" || head[2] !== "intst" || head[3] !== "totmi")
    throw new Error(`routelog: unexpected header "${head.join(",")}"`);
  for (let i = 1; i < lines.length; i++) {
    const raw = (lines[i] as string).replace(/\r$/, "");
    if (raw.trim() === "") continue;
    const f = splitCsv(raw);
    if (f.length !== head.length)
      throw new Error(`routelog: line ${String(i + 1)} has ${String(f.length)} fields`);
    const miles = Number(f[3]);
    if (!Number.isFinite(miles) || !/^\d+$/.test((f[1] as string).trim()))
      throw new Error(`routelog: line ${String(i + 1)} has no state or miles ("${raw}")`);
    out.push({ state: Number(f[1]), route: (f[2] as string).trim(), miles });
  }
  return out;
}
