// sdk/system/commands.js — the shared desktop host-command registry (#106 item 5,
// §11–12 of docs/terminal.md). Desktop verbs (`open`, `quit`) are COMMANDS,
// not shell builtins: each entry matches the runner command contract —
//   ({ argv, env, cwd, stdin, stdout, stderr }) => number | Promise<number>
// — and the ash (sh.wasm) tab consults the registry in its spawn callbacks
// (sh-session.ts) BEFORE the wasm applet map, so `open calc` works — including
// inside pipelines and `$()`, which a shell builtin never could (the fork
// wall, §23.4).
//
// Dependency-light by design: a pure factory over an injected `desktop`
// (the app-registry handoff lives in apps/terminal/desktop.js), so this
// module loads headless under `bun test` with a fake.

const enc = new TextEncoder();

interface Desktop {
  open: (target: string, args?: string[], context?: HostCtx) => Promise<void>;
  quit: (target: string) => Promise<void>;
  listMounts?: () => Promise<
    Array<{ path: string; backend: string; writable: string; removable: boolean }>
  >;
  listMounters?: () => Promise<
    Array<{ type: string; argForm: string; summary: string; isDevice: boolean }>
  >;
  mountType?: (type: string) => Promise<string | null | undefined>;
  mountPath?: (absPath: string) => Promise<string>;
  unmount?: (absPath: string) => Promise<boolean>;
}

interface HostCtx {
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: { read(): Promise<Uint8Array | null> };
  signal?: AbortSignal;
  stdout: { write: (b: Uint8Array) => void };
  stderr: { write: (b: Uint8Array) => void };
}

// Preserve the terminal's existing rendering of thrown values (including
// non-Error envelopes and nullish values), without asserting they are Errors.
function commandFailure(value: unknown): string {
  const message = (value as { message?: unknown } | null | undefined)?.message ?? value;
  // oxlint-disable-next-line typescript/restrict-template-expressions -- Preserve the existing terminal interpolation of arbitrary thrown values.
  return `${message}`;
}

// Resolve a possibly-relative path against `cwd`, collapsing `.`/`..` —
// same normalization ash's spawn bridge uses (resolveAgainstCwd, sh-session.ts).
function resolvePath(cwd: string, p: string) {
  const abs = p.startsWith("/") ? p : (cwd === "/" ? "" : cwd) + "/" + p;
  const out = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

// Usage text is built from the desktop's mounter catalog, so every
// available volume type documents itself — nothing here names one.
async function mountUsage(desktop: Desktop) {
  const rows: [string, string][] = [["mount", "list mounted volumes"]];
  for (const mt of (await desktop.listMounters?.()) ?? []) {
    rows.push([`mount ${mt.argForm}`, mt.summary]);
  }
  const width = Math.max(...rows.map(([form]) => form.length)) + 6;
  return (
    rows
      .map(
        ([form, summary], i) => `${i === 0 ? "usage: " : "       "}${form.padEnd(width)}${summary}`,
      )
      .join("\n") + "\n"
  );
}

/**
 * Build the host-command map.
 * @param {{ open: (target: string, args?: string[]) => Promise<void>,
 *           quit: (target: string) => Promise<void>,
 *           listMounts?: () => Promise<Array<{ path: string, backend: string,
 *             writable: string, removable: boolean }>>,
 *           listMounters?: () => Promise<Array<{ type: string, argForm: string,
 *             summary: string, isDevice: boolean }>>,
 *           mountType?: (type: string) => Promise<string | null | undefined>,
 *           mountPath?: (absPath: string) => Promise<string>,
 *           unmount?: (absPath: string) => Promise<boolean> }} desktop
 * @returns {Map<string, (ctx: {
 *   argv: string[], cwd?: string, stdout: { write: (b: Uint8Array) => void },
 *   stderr: { write: (b: Uint8Array) => void },
 * }) => Promise<number>>}
 */
export function createHostCommands(
  desktop: Desktop,
): Map<string, (ctx: HostCtx) => Promise<number>> {
  const m: Map<string, (ctx: HostCtx) => Promise<number>> = new Map();
  const err = (ctx: HostCtx, s: string) => {
    ctx.stderr.write(enc.encode(s));
  };
  const out = (ctx: HostCtx, s: string) => {
    ctx.stdout.write(enc.encode(s));
  };

  m.set("open", async (ctx: HostCtx) => {
    if (!ctx.argv[1]) {
      err(ctx, "open: usage: open <app|path>\n");
      return 1;
    }
    try {
      await desktop.open(ctx.argv[1], ctx.argv.slice(2), ctx);
      return 0;
    } catch (e) {
      err(ctx, `open: ${commandFailure(e)}\n`);
      return 1;
    }
  });

  m.set("quit", async (ctx: HostCtx) => {
    const target = ctx.argv[1];
    if (!target) {
      err(ctx, "quit: usage: quit <app|pid>\n");
      return 1;
    }
    try {
      await desktop.quit(target);
      return 0;
    } catch (e) {
      err(ctx, `quit: ${commandFailure(e)}\n`);
      return 1;
    }
  });

  // `mount` — the Yore Shell's volume verb (#409 follow-up). Forms:
  //   mount               list every mount (backend, path, policy, removable)
  //   mount <arg>         dispatch over the mounter catalog: a device-style
  //                       type name (`mount host`) mounts via its picker;
  //                       anything else is a VFS path (resolved against cwd)
  //                       handed to whichever mounter claims the entry.
  // No volume type is named here — the catalog (sdk/system/files/internal/mounters.js) is
  // the source of truth, and the usage text is generated from it.
  m.set("mount", async (ctx: HostCtx) => {
    const arg = ctx.argv[1];
    if (arg === "-h" || arg === "--help" || ctx.argv.length > 2) {
      err(ctx, await mountUsage(desktop));
      return 1;
    }
    try {
      if (!arg) {
        const flag: Record<string, string> = { yes: "rw", no: "ro", partial: "rw, partial" };
        for (const mnt of (await desktop.listMounts?.()) ?? []) {
          const opts = (flag[mnt.writable] || mnt.writable) + (mnt.removable ? ", removable" : "");
          out(ctx, `${mnt.backend} on ${mnt.path} (${opts})\n`);
        }
        return 0;
      }
      // Device-style type names win over path interpretation; a picker
      // resolving to null means the user cancelled it.
      let volPath = await desktop.mountType?.(arg);
      if (volPath === null) {
        err(ctx, "mount: cancelled\n");
        return 1;
      }
      if (volPath === undefined) {
        volPath = await desktop.mountPath?.(resolvePath(ctx.cwd || "/", arg));
      }
      out(ctx, `mounted on ${String(volPath)}\n`);
      return 0;
    } catch (e) {
      err(ctx, `mount: ${commandFailure(e)}\n`);
      return 1;
    }
  });

  // `umount <volume>` — eject a removable volume (mounted disc image or
  // host folder). Silent on success, unix-style.
  m.set("umount", async (ctx: HostCtx) => {
    if (!ctx.argv[1] || ctx.argv.length > 2) {
      err(ctx, "umount: usage: umount <volume-path>\n");
      return 1;
    }
    const path = resolvePath(ctx.cwd || "/", ctx.argv[1]);
    try {
      if (await desktop.unmount?.(path)) return 0;
      err(ctx, `umount: ${path}: not a removable volume\n`);
      return 1;
    } catch (e) {
      err(ctx, `umount: ${commandFailure(e)}\n`);
      return 1;
    }
  });

  return m;
}
