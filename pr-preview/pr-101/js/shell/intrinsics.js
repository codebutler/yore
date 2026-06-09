// js/shell/intrinsics.js — the JS shell intrinsics (§11–12 of
// docs/terminal.md): the ONLY commands that aren't WASI processes, because
// they mutate state that lives outside a sandboxed process — the shell's cwd /
// env / aliases, or the desktop (via the registry). Everything else (ls, cat,
// echo, pwd, …) is a real /bin program the kernel spawns.
//
// Each entry matches exec.js's builtin contract:
//   ({ scope, argv, io, kernel, env, ctx }) => number | Promise<number>
// They run IN the executor's current scope (so `cd` in a subshell doesn't leak
// — exec hands a cloned scope), which is why they can't be kernel processes.
//
// Pure-ish: the only outside reach is via injected deps (vfs for `cd`
// validation, desktop for `open`/`quit`), so the whole table is unit-testable
// with fakes.

const enc = new TextEncoder();

function resolvePath(cwd, p) {
  const abs = p.startsWith("/") ? p : (cwd === "/" ? "" : cwd) + "/" + p;
  const out = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

/**
 * Build the intrinsics map.
 * @param {{
 *   vfs?: { stat: (p: string) => Promise<{type:string}|null> },
 *   desktop?: { open: (target: string, args?: string[]) => Promise<void>,
 *               quit: (target: string) => Promise<void> },
 *   isExternal?: (name: string) => boolean,
 * }} [deps]
 * @returns {Map<string, Function>}
 */
export function createIntrinsics(deps = {}) {
  const { vfs, desktop, isExternal } = deps;
  const m = new Map();
  const out = (io, s) => io.stdout.write(enc.encode(s));
  const err = (io, s) => io.stderr.write(enc.encode(s));
  const aliasesOf = (scope) => (scope.aliases ??= {});

  m.set("cd", async ({ scope, argv, io }) => {
    const arg = argv[1] ?? scope.vars.HOME ?? "/";
    const raw = arg === "-" ? (scope.vars.OLDPWD ?? scope.cwd) : arg;
    const dest = resolvePath(scope.cwd, raw);
    if (vfs) {
      const st = await vfs.stat(dest);
      if (!st) {
        err(io, `cd: ${arg}: No such file or directory\n`);
        return 1;
      }
      if (st.type !== "dir") {
        err(io, `cd: ${arg}: Not a directory\n`);
        return 1;
      }
    }
    scope.vars.OLDPWD = scope.cwd;
    scope.cwd = dest;
    scope.vars.PWD = dest;
    if (arg === "-") out(io, dest + "\n"); // `cd -` echoes the new dir
    return 0;
  });

  m.set("export", ({ scope, argv, io }) => {
    if (argv.length === 1) {
      for (const k of [...scope.exported].sort()) {
        out(io, `export ${k}=${JSON.stringify(scope.vars[k] ?? "")}\n`);
      }
      return 0;
    }
    for (const a of argv.slice(1)) {
      const eq = a.indexOf("=");
      if (eq === -1) {
        scope.exported.add(a);
      } else {
        scope.vars[a.slice(0, eq)] = a.slice(eq + 1);
        scope.exported.add(a.slice(0, eq));
      }
    }
    return 0;
  });

  m.set("unset", ({ scope, argv }) => {
    for (const a of argv.slice(1)) {
      delete scope.vars[a];
      scope.exported.delete(a);
      delete aliasesOf(scope)[a];
    }
    return 0;
  });

  m.set("alias", ({ scope, argv, io }) => {
    const al = aliasesOf(scope);
    if (argv.length === 1) {
      for (const k of Object.keys(al).sort()) out(io, `alias ${k}='${al[k]}'\n`);
      return 0;
    }
    let status = 0;
    for (const a of argv.slice(1)) {
      const eq = a.indexOf("=");
      if (eq === -1) {
        if (al[a] != null) out(io, `alias ${a}='${al[a]}'\n`);
        else {
          err(io, `alias: ${a}: not found\n`);
          status = 1;
        }
      } else {
        al[a.slice(0, eq)] = a.slice(eq + 1);
      }
    }
    return status;
  });

  m.set("unalias", ({ scope, argv }) => {
    const al = aliasesOf(scope);
    for (const a of argv.slice(1)) delete al[a];
    return 0;
  });

  m.set("exit", ({ scope, argv }) => {
    const code = argv[1] != null ? Number.parseInt(argv[1], 10) || 0 : scope.status;
    scope.exitRequested = { code };
    return code;
  });

  const noop = () => 0;
  m.set(":", noop);
  m.set("true", noop);
  m.set("false", () => 1);

  m.set("clear", ({ io }) => {
    out(io, "\x1b[2J\x1b[H");
    return 0;
  });

  const known = (scope, name) => {
    if (aliasesOf(scope)[name] != null) return "alias";
    if (m.has(name)) return "builtin";
    if (isExternal?.(name)) return "external";
    return null;
  };

  m.set("type", ({ scope, argv, io }) => {
    let status = 0;
    for (const name of argv.slice(1)) {
      const kind = known(scope, name);
      if (kind === "alias") out(io, `${name} is aliased to \`${aliasesOf(scope)[name]}'\n`);
      else if (kind === "builtin") out(io, `${name} is a shell builtin\n`);
      else if (kind === "external") out(io, `${name} is /bin/${name}\n`);
      else {
        err(io, `type: ${name}: not found\n`);
        status = 1;
      }
    }
    return status;
  });

  m.set("which", ({ scope, argv, io }) => {
    let status = 0;
    for (const name of argv.slice(1)) {
      const kind = known(scope, name);
      if (kind === "builtin" || kind === "alias") out(io, `${name}: shell built-in command\n`);
      else if (kind === "external") out(io, `/bin/${name}\n`);
      else status = 1;
    }
    return status;
  });

  // Foreground-only in v1 (full job control is deferred, §10.3).
  m.set("jobs", () => 0);
  m.set("fg", ({ io }) => {
    err(io, "fg: no job control\n");
    return 1;
  });
  m.set("bg", ({ io }) => {
    err(io, "bg: no job control\n");
    return 1;
  });

  m.set("open", async ({ argv, io }) => {
    if (!desktop) {
      err(io, "open: not supported here\n");
      return 1;
    }
    if (!argv[1]) {
      err(io, "open: usage: open <app|path>\n");
      return 1;
    }
    try {
      await desktop.open(argv[1], argv.slice(2));
      return 0;
    } catch (e) {
      err(io, `open: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  m.set("quit", async ({ argv, io }) => {
    if (!desktop) {
      err(io, "quit: not supported here\n");
      return 1;
    }
    try {
      await desktop.quit(argv[1]);
      return 0;
    } catch (e) {
      err(io, `quit: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  return m;
}
