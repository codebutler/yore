// js/host-commands.js — the shared desktop host-command registry (#106 item 5,
// §11–12 of docs/terminal.md). Desktop verbs (`open`, `quit`) are COMMANDS,
// not shell builtins: each entry matches the kernel/runner command contract —
//   ({ argv, env, cwd, stdin, stdout, stderr }) => number | Promise<number>
// — so BOTH shells reach the desktop through their normal command path:
//   • the JS shell registers them as kernel builtins (`installHostCommands`
//     in session.js) and resolves them via its ordinary kernel.spawn miss
//     path (exec.js anticipated exactly this seam);
//   • the ash (sh.wasm) tab consults the registry in its spawn callbacks
//     (sh-session.js) BEFORE the wasm applet map, so `open calc` works in the
//     ash tab — including inside pipelines and `$()`, which a shell builtin
//     never could (the fork wall, §23.4).
//
// Dependency-light by design: a pure factory over an injected `desktop`
// (the app-registry handoff lives in js/apps/terminal/desktop.js), so this
// module loads headless under `bun test` with a fake.

const enc = new TextEncoder();

// Resolve a possibly-relative path against `cwd`, collapsing `.`/`..` —
// same normalization the shells use (exec.js resolvePath).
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
async function mountUsage(desktop: {
        open?: (target: string, args?: string[]) => Promise<void>; quit?: (target: string) => Promise<void>; listMounts?: () => Promise<Array<{
            path: string; backend: string;
            writable: string; removable: boolean;
        }>>; listMounters: any; mountType?: (type: string) => Promise<string | null | undefined>; mountPath?: (absPath: string) => Promise<string>; unmount?: (absPath: string) => Promise<boolean>;
    }) {
  const rows = [["mount", "list mounted volumes"]];
  for (const mt of await desktop.listMounters()) {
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
export function createHostCommands(desktop: {
        open: (target: string, args?: string[]) => Promise<void>;
        quit: (target: string) => Promise<void>;
        listMounts?: () => Promise<Array<{
            path: string; backend: string;
            writable: string; removable: boolean;
        }>>;
        listMounters?: () => Promise<Array<{
            type: string; argForm: string;
            summary: string; isDevice: boolean;
        }>>;
        mountType?: (type: string) => Promise<string | null | undefined>;
        mountPath?: (absPath: string) => Promise<string>;
        unmount?: (absPath: string) => Promise<boolean>;
    }): Map<string, (ctx: {
    argv: string[]; cwd?: string; stdout: { write: (b: Uint8Array) => void; };
    stderr: { write: (b: Uint8Array) => void; };
}) => Promise<number>> {
  const m = new Map();
  const err = (ctx: { stderr: { write: (arg0: Uint8Array<ArrayBuffer>) => any; }; }, s: string) => ctx.stderr.write(enc.encode(s));
  const out = (ctx: { stdout: { write: (arg0: Uint8Array<ArrayBuffer>) => any; }; }, s: string) => ctx.stdout.write(enc.encode(s));

  m.set("open", async (ctx: { argv: string[]; }) => {
    if (!ctx.argv[1]) {
      err(ctx, "open: usage: open <app|path>\n");
      return 1;
    }
    try {
      await desktop.open(ctx.argv[1], ctx.argv.slice(2));
      return 0;
    } catch (e) {
      err(ctx, `open: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  m.set("quit", async (ctx: { argv: string[]; }) => {
    try {
      await desktop.quit(ctx.argv[1]);
      return 0;
    } catch (e) {
      err(ctx, `quit: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  // `mount` — the PC shell's volume verb (#409 follow-up). Forms:
  //   mount               list every mount (backend, path, policy, removable)
  //   mount <arg>         dispatch over the mounter catalog: a device-style
  //                       type name (`mount host`) mounts via its picker;
  //                       anything else is a VFS path (resolved against cwd)
  //                       handed to whichever mounter claims the entry.
  // No volume type is named here — the catalog (js/vfs/mounters.js) is
  // the source of truth, and the usage text is generated from it.
  m.set("mount", async (ctx: { argv: string | any[]; cwd: any; }) => {
    const arg = ctx.argv[1];
    if (arg === "-h" || arg === "--help" || ctx.argv.length > 2) {
      err(ctx, await mountUsage(desktop));
      return 1;
    }
    try {
      if (!arg) {
        const flag = { yes: "rw", no: "ro", partial: "rw, partial" };
        for (const mnt of await desktop.listMounts()) {
          const opts = (flag[mnt.writable] || mnt.writable) + (mnt.removable ? ", removable" : "");
          out(ctx, `${mnt.backend} on ${mnt.path} (${opts})\n`);
        }
        return 0;
      }
      // Device-style type names win over path interpretation; a picker
      // resolving to null means the user cancelled it.
      let volPath = await desktop.mountType(arg);
      if (volPath === null) {
        err(ctx, "mount: cancelled\n");
        return 1;
      }
      if (volPath === undefined) {
        volPath = await desktop.mountPath(resolvePath(ctx.cwd || "/", arg));
      }
      out(ctx, `mounted on ${volPath}\n`);
      return 0;
    } catch (e) {
      err(ctx, `mount: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  // `umount <volume>` — eject a removable volume (mounted disc image or
  // host folder). Silent on success, unix-style.
  m.set("umount", async (ctx: { argv: string | any[]; cwd: any; }) => {
    if (!ctx.argv[1] || ctx.argv.length > 2) {
      err(ctx, "umount: usage: umount <volume-path>\n");
      return 1;
    }
    const path = resolvePath(ctx.cwd || "/", ctx.argv[1]);
    try {
      if (await desktop.unmount(path)) return 0;
      err(ctx, `umount: ${path}: not a removable volume\n`);
      return 1;
    } catch (e) {
      err(ctx, `umount: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  return m;
}

/**
 * Register every host command as a kernel JS builtin (the JS shell's path).
 * @param {{ register: (name: string, fn: Function) => void }} kernel
 * @param {Parameters<typeof createHostCommands>[0]} desktop
 * @returns {string[]} the registered command names (for completion lists)
 */
export function installHostCommands(kernel: { register: (name: string, fn: Function) => void; }, desktop: Parameters<typeof createHostCommands>[0]): string[] {
  const m = createHostCommands(desktop);
  for (const [name, fn] of m) kernel.register(name, fn);
  return [...m.keys()];
}
