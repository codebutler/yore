// The drive C: of a place, from outside: what is on it, and what is written to
// it before its program first runs. It is two folders laid over each other: the
// changes made in the place over the base that all places share.
//
// Once a program has run, its changes may be anything, links to the user's
// files too. So nothing is written there any more, and no link is followed.
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";

export interface RegistryValue {
  readonly key: string;
  /** None: only the key is made. */
  readonly name?: string;
  /** Windows' number for it: 1 text, 3 bytes, 4 a number. */
  readonly type?: number;
  readonly data?: string | number | readonly number[];
}

/** What an installer leaves on a computer, for a program that came without. */
export interface WindowsSetup {
  readonly registry?: readonly RegistryValue[];
  readonly ini?: readonly {
    readonly file: string;
    readonly section: string;
    readonly key: string;
    readonly value: string | number;
  }[];
  /** Files of the program's folder that it looks for on its drive C:. */
  readonly files?: readonly {
    /** Its place in the folder. */
    readonly from: string;
    /** "c:\\…" */
    readonly to: string;
  }[];
  /** The Windows it is told it runs on: "win98", "nt40", … */
  readonly version?: string;
}

/** The parts of "C:\\a\\b"; null for another drive, or one that leads up. */
export function driveParts(path: string): string[] | null {
  const match = /^c:[\\/]+(.*)$/is.exec(path);
  const parts = match?.[1]?.split(/[\\/]+/).filter(Boolean) ?? null;
  return parts?.includes("..") ? null : parts;
}

async function inFolder(folder: string, name: string): Promise<string | null> {
  const names = await readdir(folder).catch(() => []);
  const wanted = name.toLowerCase();
  const found = names.find((it) => it === name) ?? names.find((it) => it.toLowerCase() === wanted);
  return found === undefined ? null : join(folder, found);
}

/** Where Wine has drive C: in a prefix. */
export const DRIVE_C = "drive_c";

/** Where a file of drive C: is, whatever letters it is spelled in: in the first
 *  of `prefixes` that has it. Null: it is not there, or a link. */
export async function onDrive(
  prefixes: readonly string[],
  parts: readonly string[],
): Promise<string | null> {
  for (const prefix of prefixes) {
    let at: string | null = prefix;
    for (const part of [DRIVE_C, ...parts]) {
      const next: string | null = await inFolder(at, part);
      const info = next === null ? null : await lstat(next).catch(() => null);
      // What was deleted of the base is marked so in the changes.
      if (info?.isCharacterDevice() || info?.isSymbolicLink()) return null;
      at = info && next;
      if (at === null) break;
    }
    if (at !== null) return at;
  }
  return null;
}

/** `text`, an INI file, with one value set. */
export function withIniValue(
  text: string,
  section: string,
  key: string,
  value: string | number,
): string {
  const lines = text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : [];
  const line = `${key}=${String(value)}`;
  const isHead = (it: string) => /^\s*\[.*\]\s*$/.test(it);
  const head = lines.findIndex(
    (it) => isHead(it) && it.trim().toLowerCase() === `[${section.toLowerCase()}]`,
  );
  if (head < 0) lines.push(`[${section}]`, line);
  else {
    const after = lines.findIndex((it, index) => index > head && isHead(it));
    const end = after < 0 ? lines.length : after;
    const old = lines.findIndex(
      (it, index) =>
        index > head && index < end && it.split("=")[0]?.trim().toLowerCase() === key.toLowerCase(),
    );
    if (old < 0) lines.splice(end, 0, line);
    else lines[old] = line;
  }
  return `${lines.join("\r\n")}\r\n`;
}

const HIVES: Readonly<Record<string, string>> = {
  HKCU: "HKEY_CURRENT_USER",
  HKLM: "HKEY_LOCAL_MACHINE",
  HKCR: "HKEY_CLASSES_ROOT",
  HKU: "HKEY_USERS",
};

/** A file for `regedit`. */
export function registryText(values: readonly RegistryValue[]): string {
  const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;
  const hex = (bytes: Iterable<number>) =>
    [...bytes].map((byte) => (byte & 0xff).toString(16).padStart(2, "0")).join(",");
  const lines = ["Windows Registry Editor Version 5.00", ""];
  for (const { key, name, type = 1, data = "" } of values) {
    const [hive = "", ...rest] = key.split("\\");
    lines.push(`[${[HIVES[hive.toUpperCase()] ?? hive, ...rest].join("\\")}]`);
    if (name !== undefined) {
      const [TEXT, NUMBER] = [1, 4];
      let value: string;
      if (typeof data === "object") value = `hex(${type.toString(16)}):${hex(data)}`;
      else if (type === NUMBER)
        value = `dword:${(Number(data) >>> 0).toString(16).padStart(8, "0")}`;
      else if (type === TEXT) value = quoted(String(data));
      else {
        // The other texts (with %…%, lists) go as their bytes.
        const words = Uint16Array.from(`${String(data)}\0`, (char) => char.charCodeAt(0));
        value = `hex(${type.toString(16)}):${hex(new Uint8Array(words.buffer))}`;
      }
      lines.push(`${name ? quoted(name) : "@"}=${value}`);
    }
    lines.push("");
  }
  return lines.join("\r\n");
}

/** Sections of `win.ini` that Windows reads from the registry instead, as
 *  Wine's own setup has them (`IniFileMapping` in wine.inf). */
const MAPPED: Readonly<Record<string, string>> = {
  desktop: "Control Panel\\Desktop",
  devices: "Software\\Microsoft\\Windows NT\\CurrentVersion\\Devices",
  extensions: "Software\\Microsoft\\Windows NT\\CurrentVersion\\Extensions",
  intl: "Control Panel\\International",
  printerports: "Software\\Microsoft\\Windows NT\\CurrentVersion\\PrinterPorts",
  sounds: "Control Panel\\Sounds",
  windows: "Software\\Microsoft\\Windows NT\\CurrentVersion\\Windows",
};

export const REGISTRY_FILE = "C:\\windows\\temp\\yore-setup.reg";

/** Puts on the drive of a new place what the program's installer would have.
 *  `folder` is the program's, as the program will see it. Resolves with whether
 *  there is a `REGISTRY_FILE` to read in. */
export async function setUpDrive(
  changes: string,
  base: string,
  folder: string,
  setup: WindowsSetup,
): Promise<boolean> {
  /** Where to put a file so that it lies over the base's folders. */
  const placeOf = async (parts: readonly string[]) => {
    let [known, at] = [join(base, DRIVE_C), join(changes, DRIVE_C)];
    for (const part of parts.slice(0, -1)) {
      const there = await inFolder(known, part);
      const mine = await inFolder(at, part);
      const name = (there ?? mine)?.split("/").at(-1) ?? part;
      [known, at] = [join(known, name), join(at, name)];
    }
    const last = parts.at(-1) ?? "";
    await mkdir(at, { recursive: true });
    return { base: (await inFolder(known, last)) ?? join(known, last), changed: join(at, last) };
  };
  for (const { from, to } of setup.files ?? []) {
    const parts = driveParts(to);
    if (!parts?.length) continue;
    const { changed } = await placeOf(parts);
    await rm(changed, { force: true });
    await symlink(join(folder, from), changed);
  }
  const mapped: RegistryValue[] = [];
  for (const { file, section, key, value } of setup.ini ?? []) {
    const instead = /^win\.ini$/i.test(file) ? MAPPED[section.toLowerCase()] : undefined;
    if (instead) {
      mapped.push({ key: `HKCU\\${instead}`, name: key, type: 1, data: String(value) });
      continue;
    }
    const at = await placeOf(driveParts(file) ?? ["windows", file]);
    const text =
      (await readFile(at.changed, "latin1").catch(() => null)) ??
      (await readFile(at.base, "latin1").catch(() => ""));
    await writeFile(at.changed, withIniValue(text, section, key, value), "latin1");
  }
  const registry = [
    ...(setup.registry ?? []),
    ...mapped,
    ...(setup.version
      ? [{ key: "HKCU\\Software\\Wine", name: "Version", type: 1, data: setup.version }]
      : []),
  ];
  if (!registry.length) return false;
  const { changed } = await placeOf(driveParts(REGISTRY_FILE) ?? []);
  await mkdir(dirname(changed), { recursive: true });
  // What Windows' own regedit writes: words, with their mark in front.
  await writeFile(changed, `\ufeff${registryText(registry)}`, "utf16le");
  return true;
}

async function isSame(one: string, other: string): Promise<boolean> {
  const a = await open(one);
  let b: FileHandle | null = null;
  try {
    b = await open(other).catch(() => null);
    if (!b || (await a.stat()).size !== (await b.stat()).size) return false;
    const PIECE = 1 << 20;
    const [left, right] = [Buffer.alloc(PIECE), Buffer.alloc(PIECE)];
    for (;;) {
      const [got, same] = await Promise.all([a.read(left, 0, PIECE), b.read(right, 0, PIECE)]);
      if (got.bytesRead !== same.bytesRead) return false;
      if (!got.bytesRead) return true;
      if (left.compare(right, 0, same.bytesRead, 0, got.bytesRead) !== 0) return false;
    }
  } finally {
    await Promise.all([a.close(), b?.close()]);
  }
}

/** Takes away the files in `changes` that are as in `base`: Wine copies its
 *  libraries to every drive it brings up to date. */
export async function dropCopies(changes: string, base: string): Promise<void> {
  for (const entry of await readdir(changes, { withFileTypes: true }).catch(() => [])) {
    const [mine, shared] = [join(changes, entry.name), join(base, entry.name)];
    const there = await lstat(shared).catch(() => null);
    if (entry.isDirectory() && there?.isDirectory()) await dropCopies(mine, shared);
    else if (entry.isFile() && there?.isFile() && (await isSame(mine, shared))) await rm(mine);
  }
}
