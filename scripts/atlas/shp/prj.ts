/**
 * Reads the .prj (ESRI WKT) files of the history sources into one of the two
 * coordinate systems the build accepts: NAD83/WGS84 degrees, or a NAD83
 * Albers conic in metres. Anything else throws "unsupported projection"
 * naming the file; it is never guessed.
 */

export interface GeographicCrs {
  kind: "geographic";
  datum: "NAD83" | "WGS84";
}
export interface AlbersCrs {
  kind: "albers";
  datum: "NAD83";
  a: number;
  invF: number;
  lon0: number;
  lat0: number;
  lat1: number;
  lat2: number;
  x0: number;
  y0: number;
}
export type Crs = GeographicCrs | AlbersCrs;

type Arg = string | number | Node;
interface Node {
  name: string;
  args: Arg[];
}

function tokenize(text: string, what: string): Node {
  let i = 0;
  const fail = (why: string): never => {
    throw new Error(`${what}: malformed .prj (${why} at offset ${String(i)})`);
  };
  const ws = (): void => {
    while (i < text.length && /\s/.test(text.charAt(i))) i++;
  };
  const node = (): Node => {
    ws();
    const start = i;
    while (i < text.length && /[A-Za-z0-9_]/.test(text.charAt(i))) i++;
    const name = text.slice(start, i);
    if (name === "") return fail("expected a name");
    ws();
    if (text.charAt(i) !== "[" && text.charAt(i) !== "(") return fail(`expected [ after ${name}`);
    const close = text.charAt(i) === "[" ? "]" : ")";
    i++;
    const args: Arg[] = [];
    for (;;) {
      ws();
      const c = text.charAt(i);
      if (c === "") return fail(`${name} is not closed`);
      if (c === close) {
        i++;
        return { name, args };
      }
      if (c === ",") {
        i++;
        continue;
      }
      if (c === '"') {
        const end = text.indexOf('"', i + 1);
        if (end < 0) return fail("unterminated string");
        args.push(text.slice(i + 1, end));
        i = end + 1;
      } else if (/[-+.0-9]/.test(c)) {
        const m = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(text.slice(i));
        if (m === null) return fail("bad number");
        args.push(Number(m[0]));
        i += m[0].length;
      } else args.push(node());
    }
  };
  const root = node();
  ws();
  if (i !== text.length) fail("trailing text");
  return root;
}

const kids = (n: Node, name: string): Node[] =>
  n.args.filter((a): a is Node => typeof a === "object" && a.name === name);
const first = (n: Node, name: string): Node | undefined => kids(n, name)[0];
const str = (n: Node | undefined): string | undefined => {
  const a = n?.args[0];
  return typeof a === "string" ? a : undefined;
};

function geographic(g: Node, what: string): { crs: GeographicCrs; a: number; invF: number } {
  const unsupported = (why: string): never => {
    throw new Error(`${what}: unsupported projection (${why})`);
  };
  const datumNode = first(g, "DATUM");
  const datumName = str(datumNode);
  const datum =
    datumName === "D_North_American_1983"
      ? "NAD83"
      : datumName === "D_WGS_1984"
        ? "WGS84"
        : unsupported(`datum ${JSON.stringify(datumName ?? null)}`);
  const sph = datumNode === undefined ? undefined : first(datumNode, "SPHEROID");
  const a = sph?.args[1];
  const invF = sph?.args[2];
  if (typeof a !== "number" || typeof invF !== "number") unsupported("no SPHEROID");
  const pm = first(g, "PRIMEM");
  if (pm === undefined || str(pm) !== "Greenwich" || pm.args[1] !== 0)
    unsupported("prime meridian is not Greenwich 0");
  const unit = first(g, "UNIT");
  const uf = unit?.args[1];
  if (
    unit === undefined ||
    str(unit) !== "Degree" ||
    typeof uf !== "number" ||
    Math.abs(uf - 0.0174532925199433) > 1e-12
  )
    unsupported("angular unit is not Degree");
  return { crs: { kind: "geographic", datum }, a: a as number, invF: invF as number };
}

export function parsePrj(text: string, what: string): Crs {
  const root = tokenize(text, what);
  const unsupported = (why: string): never => {
    throw new Error(`${what}: unsupported projection (${why})`);
  };
  if (root.name === "GEOGCS") return geographic(root, what).crs;
  if (root.name !== "PROJCS") return unsupported(`${root.name} root`);
  const g = first(root, "GEOGCS");
  if (g === undefined) return unsupported("PROJCS has no GEOGCS");
  const geo = geographic(g, what);
  if (geo.crs.datum !== "NAD83") return unsupported(`datum ${geo.crs.datum} under a projection`);
  const proj = str(first(root, "PROJECTION"));
  if (proj !== "Albers" && proj !== "Albers_Conic_Equal_Area")
    return unsupported(`PROJECTION ${JSON.stringify(proj ?? null)}`);
  const unit = first(root, "UNIT");
  if (unit === undefined || str(unit) !== "Meter" || unit.args[1] !== 1)
    return unsupported("linear unit is not Meter, 1.0");
  const param = (name: string): number => {
    const p = kids(root, "PARAMETER").find((k) => str(k)?.toLowerCase() === name.toLowerCase());
    const v = p?.args[1];
    if (typeof v !== "number") throw new Error(`${what}: Albers .prj lacks parameter ${name}`);
    return v;
  };
  return {
    kind: "albers",
    datum: "NAD83",
    a: geo.a,
    invF: geo.invF,
    lon0: param("Central_Meridian"),
    lat0: param("Latitude_Of_Origin"),
    lat1: param("Standard_Parallel_1"),
    lat2: param("Standard_Parallel_2"),
    x0: param("False_Easting"),
    y0: param("False_Northing"),
  };
}
