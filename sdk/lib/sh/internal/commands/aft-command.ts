// sdk/lib/sh/internal/commands/aft-command.ts — `aft` CLI for the Yore Shell.
//
// Talks to Yore's AppleTalk / AfterTalk service (EtherTalk Phase 2 over vnet
// via aftertalk.wasm, plus AFP-over-TCP/DSI over vnet) and YoreFS (`/Volumes/`).
// Works inside BusyBox ash pipelines, redirects, and command substitution
// (`aft talk discover | grep AFP`, `aft afp mount ... && ls /Volumes/...`).
//
// Pure & headless-importable: `executeAft` takes an injectable `AftBackend`
// (unit-tested in `aft-command.test.ts`); `runAft` dynamic-imports the live
// AppleTalk, vnet, and VFS services.

import type {
  AfpCredentials,
  AfpItemInfo,
  AfpVolumeInfo,
  AppleTalkProbeResult,
  AppleTalkServiceEntry,
  AppleTalkStatus,
  MountAfpOptions,
  MountedAfpVolume,
} from "../../../../system/appletalk.ts";

const enc = new TextEncoder();

export interface AftCtx {
  argv: string[];
  cwd: string;
  stdout: { write: (b: Uint8Array) => void };
  stderr: { write: (b: Uint8Array) => void };
  tty?: boolean;
  signal?: AbortSignal;
}

export interface AftStatusSnapshot {
  readonly vnetEnabled: boolean;
  readonly vnetCidr: string;
  readonly vnetPorts: number;
  readonly appleTalk: AppleTalkStatus;
  readonly mounts: readonly MountedAfpVolume[];
}

/** Injectable service facade so every subcommand is unit-tested headless. */
export interface AftBackend {
  homeDir(): string;
  getStatus(): Promise<AftStatusSnapshot>;
  discover(opts: {
    type?: string;
    timeoutMs?: number;
    includeSelf?: boolean;
  }): Promise<AppleTalkServiceEntry[]>;
  probe(target: string, opts?: { timeoutMs?: number }): Promise<AppleTalkProbeResult>;
  listVolumes(target: string, creds?: AfpCredentials): Promise<AfpVolumeInfo[]>;
  listDir(
    target: string,
    volume: string,
    path: string,
    creds?: AfpCredentials,
  ): Promise<AfpItemInfo[]>;
  statPath(
    target: string,
    volume: string,
    path: string,
    creds?: AfpCredentials,
  ): Promise<AfpItemInfo>;
  readFile(
    target: string,
    volume: string,
    path: string,
    creds?: AfpCredentials,
  ): Promise<Uint8Array>;
  writeFile(
    target: string,
    volume: string,
    path: string,
    bytes: Uint8Array,
    creds?: AfpCredentials,
  ): Promise<void>;
  mkdir(target: string, volume: string, path: string, creds?: AfpCredentials): Promise<void>;
  remove(target: string, volume: string, path: string, creds?: AfpCredentials): Promise<void>;
  mount(opts: MountAfpOptions): Promise<MountedAfpVolume>;
  unmount(mountPath: string): Promise<boolean>;
  readLocalFile(path: string): Promise<Uint8Array>;
  writeLocalFile(path: string, bytes: Uint8Array): Promise<void>;
}

interface Style {
  bold: (s: string) => string;
  dim: (s: string) => string;
  cyan: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
}

function makeStyle(useColor: boolean): Style {
  if (!useColor) {
    const id = (s: string) => s;
    return { bold: id, dim: id, cyan: id, green: id, yellow: id };
  }
  return {
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    cyan: (s) => `\x1b[36m${s}\x1b[0m`,
    green: (s) => `\x1b[32m${s}\x1b[0m`,
    yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  };
}

function padRight(s: string, width: number): string {
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function padLeft(s: string, width: number): string {
  return s.length >= width ? s : " ".repeat(width - s.length) + s;
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${String(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "-";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16);
}

/** Resolves a local YoreFS path against `cwd` and `home` (handling `~`, `.`, `..`). */
export function resolveLocalPath(raw: string, cwd: string, home: string): string {
  let path = raw;
  if (path === "~") path = home;
  else if (path.startsWith("~/")) path = `${home.replace(/\/+$/, "")}/${path.slice(2)}`;
  const abs = path.startsWith("/") ? path : `${cwd === "/" ? "" : cwd.replace(/\/+$/, "")}/${path}`;
  const out: string[] = [];
  for (const seg of abs.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

function basenameOf(p: string): string {
  const clean = p.replace(/\/+$/, "");
  const i = clean.lastIndexOf("/");
  return i >= 0 ? clean.slice(i + 1) : clean;
}

interface ParsedFlags {
  opts: Record<string, string | boolean>;
  positional: string[];
}

export function parseAftFlags(
  args: readonly string[],
  valueFlags: ReadonlySet<string>,
  boolFlags: ReadonlySet<string>,
  shortMap: Readonly<Record<string, string>> = {},
): ParsedFlags {
  const opts: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === undefined) continue;
    if (tok === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const rawName = eq >= 0 ? tok.slice(2, eq) : tok.slice(2);
      const name = rawName.toLowerCase();
      if (name === "help") {
        opts.help = true;
        continue;
      }
      if (boolFlags.has(name)) {
        opts[name] = eq >= 0 ? !/^(0|false|no)$/i.test(tok.slice(eq + 1)) : true;
        continue;
      }
      if (valueFlags.has(name)) {
        if (eq >= 0) {
          opts[name] = tok.slice(eq + 1);
        } else if (i + 1 < args.length) {
          opts[name] = args[++i] ?? "";
        } else {
          throw new Error(`Missing value for --${name}`);
        }
        continue;
      }
      throw new Error(`Unknown option: --${rawName}`);
    }
    if (tok.startsWith("-") && tok.length === 2) {
      const shortKey = tok.charAt(1);
      if (shortKey === "h") {
        opts.help = true;
        continue;
      }
      const mapped = shortMap[shortKey];
      if (mapped && boolFlags.has(mapped)) {
        opts[mapped] = true;
        continue;
      }
      if (mapped && valueFlags.has(mapped)) {
        if (i + 1 < args.length) {
          opts[mapped] = args[++i] ?? "";
        } else {
          throw new Error(`Missing value for -${shortKey}`);
        }
        continue;
      }
      throw new Error(`Unknown option: ${tok}`);
    }
    positional.push(tok);
  }
  return { opts, positional };
}

function strOpt(opts: Record<string, string | boolean>, key: string): string | undefined {
  const v = opts[key];
  return typeof v === "string" ? v : undefined;
}

function credsFrom(opts: Record<string, string | boolean>): AfpCredentials | undefined {
  const user = strOpt(opts, "user");
  const password = strOpt(opts, "password");
  const volumePassword = strOpt(opts, "vol-password");
  if (!user && !password && !volumePassword) return undefined;
  return { user, password, volumePassword };
}

function formatRootHelp(S: Style): string {
  return [
    `${S.bold("aft")} — AfterTalk AppleTalk & AFP Command-Line Tool`,
    "",
    `${S.bold("USAGE")}:`,
    "  aft <command> [subcommand] [options]",
    "",
    `${S.bold("COMMANDS")}:`,
    `  ${S.cyan("talk")}     Discover and probe AppleTalk nodes on the virtual LAN`,
    `  ${S.cyan("afp")}      Browse, transfer, and mount AFP volumes into YoreFS (/Volumes/)`,
    `  ${S.cyan("status")}   Show AppleTalk station, virtual LAN, and mounted AFP volumes`,
    `  ${S.cyan("help")}     Show help for aft or any subcommand (also --help / -h)`,
    "",
    `${S.bold("EXAMPLES")}:`,
    "  aft status",
    "  aft talk discover",
    "  aft talk discover --type AFPServer",
    '  aft talk probe "Quadra 650"',
    '  aft afp volumes "Quadra 650"',
    '  aft afp mount "Quadra 650" "Macintosh HD"',
    '  ls "/Volumes/Macintosh HD"',
    '  aft afp umount "/Volumes/Macintosh HD"',
    "",
    `Run ${S.dim("'aft <command> --help'")} for subcommand options.`,
  ].join("\n");
}

function formatTalkHelp(S: Style): string {
  return [
    `${S.bold("aft talk")} — AppleTalk NBP Discovery & Server Probing`,
    "",
    "USAGE:",
    "  aft talk discover [--type <type>] [--zone <zone>] [--timeout <sec>]",
    "  aft talk probe <host>",
    "",
    "EXAMPLES:",
    "  aft talk discover",
    "  aft talk discover --type AFPServer --timeout 2",
    '  aft talk probe "Quadra 650"',
    "  aft talk probe 65280.129",
    "  aft talk probe 10.0.2.15:548",
  ].join("\n");
}

function formatAfpHelp(S: Style): string {
  return [
    `${S.bold("aft afp")} — AppleTalk Filing Protocol & YoreFS Mounting`,
    "",
    "USAGE:",
    "  aft afp volumes <host> [--user <u>] [--password <p>]",
    "  aft afp ls      <host> <volume> [path] [--user <u>] [--password <p>]",
    "  aft afp cat     <host> <volume> <path> [--user <u>] [--password <p>]",
    "  aft afp stat    <host> <volume> <path> [--user <u>] [--password <p>]",
    "  aft afp get     <host> <volume> <remote-path> [local-path] [--user <u>] [--password <p>]",
    "  aft afp put     <local-path> <host> <volume> <remote-path> [--user <u>] [--password <p>]",
    "  aft afp mkdir   <host> <volume> <path> [--user <u>] [--password <p>]",
    "  aft afp rm      <host> <volume> <path> [--user <u>] [--password <p>]",
    "  aft afp mount   <host> <volume> [mountpoint] [--user <u>] [--password <p>] [--read-only]",
    "  aft afp umount  <mountpoint>",
    "",
    "EXAMPLES:",
    '  aft afp volumes "Quadra 650"',
    '  aft afp mount "Quadra 650" "Macintosh HD"',
    '  aft afp get "Quadra 650" "Macintosh HD" /ReadMe.txt ~/Desktop/ReadMe.txt',
    '  aft afp umount "/Volumes/Macintosh HD"',
  ].join("\n");
}

const AFP_CRED_VALUES = new Set(["user", "password", "vol-password"]);
const AFP_CRED_SHORTS: Record<string, string> = { u: "user", p: "password" };

export async function executeAft(ctx: AftCtx, backend: AftBackend): Promise<number> {
  const S = makeStyle(Boolean(ctx.tty));
  const out = (text: string) => {
    ctx.stdout.write(enc.encode(text.endsWith("\n") ? text : text + "\n"));
  };
  const errOut = (text: string) => {
    ctx.stderr.write(enc.encode(text.endsWith("\n") ? text : text + "\n"));
  };
  const ok = (text: string): number => {
    out(text);
    return 0;
  };
  const fail = (msg: string): number => {
    errOut(`aft: ${msg}`);
    return 1;
  };

  const args = ctx.argv.slice(1);
  const first = args[0]?.toLowerCase() ?? "";

  if (!first || first === "help" || first === "--help" || first === "-h") {
    const topic = first === "help" ? (args[1]?.toLowerCase() ?? "") : "";
    if (topic === "talk") return ok(formatTalkHelp(S));
    if (topic === "afp") return ok(formatAfpHelp(S));
    return ok(formatRootHelp(S));
  }

  try {
    // ── aft status ───────────────────────────────────────────────────────
    if (first === "status") {
      const snap = await backend.getStatus();
      const at = snap.appleTalk;
      const lines: string[] = [
        S.bold("AfterTalk Status"),
        `  Virtual LAN : ${snap.vnetEnabled ? S.green("active") : S.yellow("down")} (${snap.vnetCidr}, ${String(snap.vnetPorts)} guest port${snap.vnetPorts === 1 ? "" : "s"})`,
        `  AppleShare  : ${at.state === "serving" ? S.green("serving") : at.state}${at.serverName ? ` as "${at.serverName}"` : ""}${at.address ? ` (${at.address})` : ""}`,
      ];
      if (at.volumes.length > 0) {
        lines.push(`  Shared Vols : ${at.volumes.join(", ")}`);
      }
      if (at.macs.length > 0) {
        lines.push(`  Clients     : ${at.macs.map((m) => m.address).join(", ")}`);
      }
      if (at.reason && at.state !== "serving") {
        lines.push(`  Note        : ${at.reason}`);
      }
      if (snap.mounts.length === 0) {
        lines.push("  AFP Mounts  : (none)");
      } else {
        lines.push(`  AFP Mounts  : ${String(snap.mounts.length)}`);
        for (const m of snap.mounts) {
          const mode = m.readOnly ? "ro" : "rw";
          lines.push(
            `    ${S.green(m.path)}  <-  ${m.server} (${m.address}, ${m.transport}) : ${m.volume} [${mode}]`,
          );
        }
      }
      return ok(lines.join("\n"));
    }

    // ── aft talk ─────────────────────────────────────────────────────────
    if (first === "talk") {
      const sub = args[1]?.toLowerCase() ?? "";
      const subArgs = args.slice(2);
      if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
        return ok(formatTalkHelp(S));
      }
      if (sub === "discover") {
        const { opts } = parseAftFlags(
          subArgs,
          new Set(["type", "zone", "timeout"]),
          new Set(["help", "all"]),
          { t: "type", z: "zone" },
        );
        if (opts.help) return ok(formatTalkHelp(S));
        const type = opts.all ? "all" : (strOpt(opts, "type") ?? "AFPServer");
        const timeoutRaw = strOpt(opts, "timeout");
        const timeoutSec = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
        const timeoutMs =
          timeoutSec !== undefined && Number.isFinite(timeoutSec) && timeoutSec > 0
            ? Math.round(timeoutSec * 1000)
            : undefined;
        const found = await backend.discover({ type, timeoutMs, includeSelf: true });
        if (found.length === 0) {
          return ok(`No AppleTalk services of type "${type}" discovered on the virtual LAN.`);
        }
        const lines = [
          `${S.bold(padRight("NAME", 26))}  ${S.bold(padRight("TYPE", 14))}  ${S.bold(padRight("ZONE", 8))}  ${S.bold("ADDRESS")}`,
        ];
        for (const e of found) {
          const addr = `${e.address}:${String(e.socket)}${e.isSelf ? " (this computer)" : ""}`;
          lines.push(
            `${padRight(e.object, 26)}  ${S.cyan(padRight(e.type, 14))}  ${padRight(e.zone, 8)}  ${addr}`,
          );
        }
        return ok(lines.join("\n"));
      }
      if (sub === "probe") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          new Set(["timeout"]),
          new Set(["help"]),
        );
        if (opts.help) return ok(formatTalkHelp(S));
        const host = positional[0];
        if (!host) return fail("Usage: aft talk probe <host>");
        const timeoutRaw = strOpt(opts, "timeout");
        const timeoutSec = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
        const timeoutMs =
          timeoutSec !== undefined && Number.isFinite(timeoutSec) && timeoutSec > 0
            ? Math.round(timeoutSec * 1000)
            : undefined;
        const info = await backend.probe(host, { timeoutMs });
        const lines = [
          `${S.bold(info.serverName)} (${info.address}, ${info.transport})`,
          `  Machine  : ${info.machineType}`,
          `  Versions : ${info.afpVersions.join(", ") || "-"}`,
          `  UAMs     : ${info.uams.join(", ") || "-"}`,
        ];
        return ok(lines.join("\n"));
      }
      return fail(`Unknown talk subcommand '${sub}'. Run 'aft talk --help'.`);
    }

    // ── aft afp ──────────────────────────────────────────────────────────
    if (first === "afp") {
      const sub = args[1]?.toLowerCase() ?? "";
      const subArgs = args.slice(2);
      if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
        return ok(formatAfpHelp(S));
      }

      if (sub === "volumes") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        if (!host) return fail("Usage: aft afp volumes <host> [--user <u>] [--password <p>]");
        const vols = await backend.listVolumes(host, credsFrom(opts));
        if (vols.length === 0) return ok(`No volumes shared by ${host}.`);
        const lines = vols.map(
          (v) => `${v.name}${v.hasPassword ? ` ${S.yellow("(password)")}` : ""}`,
        );
        return ok(lines.join("\n"));
      }

      if (sub === "ls") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const path = positional[2] ?? "/";
        if (!host || !volume) {
          return fail("Usage: aft afp ls <host> <volume> [path] [--user <u>] [--password <p>]");
        }
        const items = await backend.listDir(host, volume, path, credsFrom(opts));
        if (items.length === 0) return ok("(empty)");
        const lines = items.map((item) => {
          const kind = item.isDir ? "d" : "-";
          const size = item.isDir ? padLeft("-", 10) : padLeft(formatBytes(item.size), 10);
          const typeCode = item.isDir ? "    " : padRight(item.macType || "-", 4);
          const name = item.isDir ? S.cyan(`${item.name}/`) : item.name;
          return `${kind}  ${size}  ${typeCode}  ${formatDate(item.modifiedAt)}  ${name}`;
        });
        return ok(lines.join("\n"));
      }

      if (sub === "stat") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const path = positional[2] ?? "/";
        if (!host || !volume) {
          return fail("Usage: aft afp stat <host> <volume> <path> [--user <u>] [--password <p>]");
        }
        const item = await backend.statPath(host, volume, path, credsFrom(opts));
        const lines = [
          `Name     : ${item.name}`,
          `Path     : ${item.path}`,
          `Kind     : ${item.isDir ? "directory" : "file"}`,
          `Size     : ${formatBytes(item.size)} (${String(item.size)} bytes)`,
          `Rsrc     : ${formatBytes(item.rsrcSize)} (${String(item.rsrcSize)} bytes)`,
          `Type     : ${item.macType || "-"} / ${item.macCreator || "-"}`,
          `Modified : ${formatDate(item.modifiedAt)}`,
          `Created  : ${formatDate(item.createdAt)}`,
        ];
        return ok(lines.join("\n"));
      }

      if (sub === "cat") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const path = positional[2];
        if (!host || !volume || !path) {
          return fail("Usage: aft afp cat <host> <volume> <path> [--user <u>] [--password <p>]");
        }
        const bytes = await backend.readFile(host, volume, path, credsFrom(opts));
        ctx.stdout.write(bytes);
        return 0;
      }

      if (sub === "get") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const remotePath = positional[2];
        const localArg = positional[3] ?? basenameOf(remotePath ?? "");
        if (!host || !volume || !remotePath || !localArg) {
          return fail(
            "Usage: aft afp get <host> <volume> <remote-path> [local-path] [--user <u>] [--password <p>]",
          );
        }
        const bytes = await backend.readFile(host, volume, remotePath, credsFrom(opts));
        const dest = resolveLocalPath(localArg, ctx.cwd, backend.homeDir());
        await backend.writeLocalFile(dest, bytes);
        return ok(`Saved ${formatBytes(bytes.length)} to ${dest}`);
      }

      if (sub === "put") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const localArg = positional[0];
        const host = positional[1];
        const volume = positional[2];
        const remotePath = positional[3];
        if (!localArg || !host || !volume || !remotePath) {
          return fail(
            "Usage: aft afp put <local-path> <host> <volume> <remote-path> [--user <u>] [--password <p>]",
          );
        }
        const src = resolveLocalPath(localArg, ctx.cwd, backend.homeDir());
        const bytes = await backend.readLocalFile(src);
        await backend.writeFile(host, volume, remotePath, bytes, credsFrom(opts));
        return ok(`Uploaded ${formatBytes(bytes.length)} to ${host}/${volume}:${remotePath}`);
      }

      if (sub === "mkdir") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const path = positional[2];
        if (!host || !volume || !path) {
          return fail("Usage: aft afp mkdir <host> <volume> <path> [--user <u>] [--password <p>]");
        }
        await backend.mkdir(host, volume, path, credsFrom(opts));
        return ok(`Created directory ${path}`);
      }

      if (sub === "rm") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help"]),
          AFP_CRED_SHORTS,
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const path = positional[2];
        if (!host || !volume || !path) {
          return fail("Usage: aft afp rm <host> <volume> <path> [--user <u>] [--password <p>]");
        }
        await backend.remove(host, volume, path, credsFrom(opts));
        return ok(`Removed ${path}`);
      }

      if (sub === "mount") {
        const { opts, positional } = parseAftFlags(
          subArgs,
          AFP_CRED_VALUES,
          new Set(["help", "read-only", "readonly"]),
          { ...AFP_CRED_SHORTS, r: "read-only" },
        );
        if (opts.help) return ok(formatAfpHelp(S));
        const host = positional[0];
        const volume = positional[1];
        const mountArg = positional[2];
        if (!host || !volume) {
          return fail(
            "Usage: aft afp mount <host> <volume> [mountpoint] [--user <u>] [--password <p>] [--read-only]",
          );
        }
        const mountPath = mountArg
          ? resolveLocalPath(mountArg, ctx.cwd, backend.homeDir())
          : undefined;
        const mounted = await backend.mount({
          host,
          volume,
          mountPath,
          user: strOpt(opts, "user"),
          password: strOpt(opts, "password"),
          volumePassword: strOpt(opts, "vol-password"),
          readOnly: Boolean(opts["read-only"] || opts.readonly),
        });
        const mode = mounted.readOnly ? "read-only" : "read/write";
        return ok(
          `Mounted ${mounted.server}/${mounted.volume} at ${S.green(mounted.path)} (${mode})`,
        );
      }

      if (sub === "umount" || sub === "unmount") {
        const { opts, positional } = parseAftFlags(subArgs, new Set(), new Set(["help"]));
        if (opts.help) return ok(formatAfpHelp(S));
        const target = positional[0];
        if (!target) return fail("Usage: aft afp umount <mountpoint>");
        const norm = resolveLocalPath(target, ctx.cwd, backend.homeDir());
        const removed = await backend.unmount(norm);
        if (!removed) return fail(`Not an AFP mount: ${norm}`);
        return ok(`Unmounted ${norm}`);
      }

      return fail(`Unknown afp subcommand '${sub}'. Run 'aft afp --help'.`);
    }

    return fail(`Unknown command '${first}'. Run 'aft help' to see available commands.`);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

async function createLiveBackend(): Promise<AftBackend> {
  const [appletalk, vnet, vfs] = await Promise.all([
    import("../../../../system/appletalk.ts"),
    import("../../../../system/vnet.ts"),
    import("../../../../system/files.ts"),
  ]);

  return {
    homeDir: () => vfs.folder("home"),
    getStatus(): Promise<AftStatusSnapshot> {
      const st = vnet.getStatus();
      return Promise.resolve({
        vnetEnabled: st.enabled,
        vnetCidr: st.cidr,
        vnetPorts: st.ports.filter((p) => p.attached).length,
        appleTalk: appletalk.appleTalkStatus.get(),
        mounts: appletalk.listAfpMounts(),
      });
    },
    discover: (opts) => appletalk.discoverAppleTalk(opts),
    probe: (target, opts) => appletalk.probeAppleTalkServer(target, opts),
    listVolumes: (target, creds) => appletalk.listAfpVolumes(target, creds),
    listDir: (target, volume, path, creds) =>
      appletalk.browseAfpDirectory(target, volume, path, creds),
    statPath: (target, volume, path, creds) => appletalk.statAfpPath(target, volume, path, creds),
    readFile: (target, volume, path, creds) => appletalk.readAfpFile(target, volume, path, creds),
    writeFile: (target, volume, path, bytes, creds) =>
      appletalk.writeAfpFile(target, volume, path, bytes, creds),
    mkdir: (target, volume, path, creds) => appletalk.mkdirAfp(target, volume, path, creds),
    remove: (target, volume, path, creds) => appletalk.removeAfp(target, volume, path, creds),
    mount: (opts) => appletalk.mountAfpShare(opts),
    unmount: (mountPath) => appletalk.unmountAfpShare(mountPath),
    async readLocalFile(path: string): Promise<Uint8Array> {
      const blob = await vfs.readBlob(path);
      return new Uint8Array(await blob.arrayBuffer());
    },
    async writeLocalFile(path: string, bytes: Uint8Array): Promise<void> {
      const blob = new Blob([bytes.slice().buffer]);
      await vfs.write(path, { type: "file", blob, size: blob.size });
    },
  };
}

/** Entry point invoked by BusyBox ash's spawn bridge (`sh-session.ts`). */
export async function runAft(ctx: AftCtx): Promise<number> {
  const backend = await createLiveBackend();
  return executeAft(ctx, backend);
}
