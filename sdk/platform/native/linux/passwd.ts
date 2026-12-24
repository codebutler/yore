// The people of this computer, as a login screen and the Users panel offer them,
// from wherever it keeps its users (`getent`). A login screen that cannot list
// them (a company's directory) still takes a typed name.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

export interface LoginUser {
  readonly name: string;
  /** What they are called; the name where they said nothing. */
  readonly label: string;
  readonly uid: number;
}

const NO_LOGIN = /\/(nologin|false|true|sync|halt|shutdown)$/;

/** The range of the people's numbers (`/etc/login.defs`). */
export function uidRange(definitions: string): readonly [number, number] {
  const value = (key: string, otherwise: number) => {
    const found = new RegExp(`^\\s*${key}\\s+(\\d+)`, "m").exec(definitions)?.[1];
    return found === undefined ? otherwise : Number(found);
  };
  return [value("UID_MIN", 1000), value("UID_MAX", 60000)];
}

export function parseUsers(
  passwd: string,
  [least, most]: readonly [number, number],
): readonly LoginUser[] {
  const found = new Map<string, LoginUser>();
  for (const line of passwd.split("\n")) {
    const [name, , uid, , gecos = "", , shell = ""] = line.split(":");
    const number = Number(uid);
    if (!name || !uid || !(number >= least && number <= most) || NO_LOGIN.test(shell)) continue;
    const capital = name.charAt(0).toUpperCase() + name.slice(1);
    const label = gecos.split(",")[0]?.replaceAll("&", () => capital);
    found.set(name, { name, label: label?.trim() || name, uid: number });
  }
  return [...found.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export async function listUsers(): Promise<readonly LoginUser[]> {
  const [passwd, definitions] = await Promise.all([
    new Promise<string>((resolve) => {
      execFile("getent", ["passwd"], { timeout: 5000 }, (_error, lines) => {
        resolve(lines);
      });
    }),
    readFile("/etc/login.defs", "utf8").catch(() => ""),
  ]);
  return parseUsers(passwd, uidRange(definitions));
}
