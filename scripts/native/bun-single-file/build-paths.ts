// Lists the machine paths in a built executable, for acceptance.sh:
//
//   bun build-paths.ts <executable>
//
// A path under this Mac's homes or temporary folders is where a file was
// compiled (__FILE__, debug info, a bundler's __dirname) and must not ship:
// any that is not declared below exits 1, printed with the packaged file it
// came from. Paths under /home/ are other machines' (mostly prebuilt engines');
// they are counted per file and do not fail.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopContentFiles } from "../desktop-content.ts";

/** Homes inside a guest, not where anything was built. Each matches the whole
 *  path component. */
const GUEST_HOMES: readonly Readonly<{ home: string; reason: string }>[] = [
  {
    home: "/Users/alpine",
    reason: "the home folder inside Champagne's Mac OS X guest: its files live there",
  },
];

// No boundary is asked for in front: Rust's strings run together, and a flag
// (-L/private/tmp/x) names a path too. It ends at the first character that is not
// printable ASCII, or that quotes or separates: " ' ` < > ( ) \ , ;
const PATHS =
  /\/(?:Users|home|private\/tmp|(?:private\/)?var\/folders)\/[A-Za-z0-9_.+@-][!#-&*+\--:=?-[\]-_a-~]*/g;

/** Every machine path in `text`, one per occurrence. */
export function machinePaths(text: string): string[] {
  return [...text.matchAll(PATHS)].map(([path]) => path);
}

/** Why a path may ship, or undefined for a build path. */
export function guestReason(path: string): string | undefined {
  return GUEST_HOMES.find(
    ({ home }) => path.startsWith(home) && !/[A-Za-z0-9_.+@-]/.test(path[home.length] ?? ""),
  )?.reason;
}

/** The distinct machine paths in a file, with how often each occurs. Read in
 *  pieces (the desktop is about a gigabyte), cut where no path is. */
function pathsInFile(file: string): Map<string, number> {
  const found = new Map<string, number>();
  const piece = Buffer.allocUnsafe(1 << 24);
  const input = openSync(file, "r");
  let rest = "";
  for (;;) {
    const length = readSync(input, piece);
    const text = rest + piece.toString("latin1", 0, length);
    const cut = length === 0 ? text.length : text.search(/[^\x21-\x7e][\x21-\x7e]*$/) + 1;
    for (const path of machinePaths(text.slice(0, cut)))
      found.set(path, (found.get(path) ?? 0) + 1);
    if (length === 0) break;
    rest = text.slice(cut);
  }
  closeSync(input);
  return found;
}

function main(executable: string): number {
  const repository = fileURLToPath(new URL("../../..", import.meta.url));
  const found = pathsInFile(executable);
  const sources = new Map<string, string[]>();
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repository, encoding: "utf8" });
  if (found.size)
    for (const file of desktopContentFiles(tracked.split("\0").filter(Boolean)))
      for (const path of new Set(
        machinePaths(readFileSync(join(repository, file)).toString("latin1")),
      ))
        sources.set(path, [...(sources.get(path) ?? []), file]);
  const list = (paths: readonly string[]) => {
    const byFile = new Map<string, string[]>();
    for (const path of paths)
      for (const file of sources.get(path) ?? ["compiled code"])
        byFile.set(file, [...(byFile.get(file) ?? []), path]);
    for (const [file, inFile] of byFile) {
      console.log(`  ${file}: ${String(inFile.length)}`);
      for (const path of inFile.slice(0, 5)) console.log(`    ${path}`);
    }
  };
  const paths = [...found.keys()].sort();
  const guests = paths.filter((path) => guestReason(path));
  const others = paths.filter((path) => path.startsWith("/home/"));
  const built = paths.filter((path) => !guestReason(path) && !path.startsWith("/home/"));
  console.log(`== ${String(built.length)} build paths, ${String(guests.length)} guest strings`);
  if (built.length) console.log("build paths:");
  list(built);
  if (guests.length) console.log("guest strings:");
  list(guests);
  if (others.length)
    console.log(`paths of other machines (not a failure): ${String(others.length)}`);
  list(others);
  return built.length ? 1 : 0;
}

if (import.meta.main) {
  const executable = process.argv[2];
  if (!executable) throw new Error("usage: build-paths.ts <executable>");
  process.exit(main(executable));
}
