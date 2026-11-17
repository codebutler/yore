// syscall-arity.mjs — static cross-check of musl syscall call-site arity vs
// kernel SYSCALL_DEFINEk arity for the linux-wasm guest (issue #137, Class 3).
//
// Why: on wasm, syscalls are TYPED indirect calls. arch/wasm/kernel/traps.c's
// __wasm_syscall_N casts the sys_call_table entry to an N-long function pointer
// and calls it — if the target's SYSCALL_DEFINEk arity k != N, that's a wasm
// signature-mismatch trap in kernel mode -> "Aiee" panic (this is exactly how
// musl's 3-arg __setxid() panicked every set*id; fixed by patches/musl/0003).
// musl picks __syscallN by the LITERAL call-site argument count
// (src/internal/syscall.h __SYSCALL_DISP), so every call site has a static
// arity and the whole class is auditable offline, with zero kernel boots.
//
// What it checks, per musl `__syscall*/__syscall_cp*/syscall*(SYS_x, …)` site:
//   - resolve SYS_x -> syscall number (arch/wasm/bits/syscall.h.in + the
//     time64/legacy aliases in src/internal/syscall.h). No number => the site
//     is dead code on wasm (inside #ifdef SYS_x) — reported as info only.
//   - number -> kernel entry point (scripts/syscall.tbl, abis common+32, plus
//     the wasm32 overwrites in arch/wasm/kernel/syscall_table.c). sys_ni_syscall
//     (or a COND_SYSCALL weak alias of it, when the feature is compiled out)
//     is SAFE: traps.c checks `fn != sys_ni_syscall` before the typed call and
//     returns -ENOSYS — that's Class 2 (dead feature), not a panic.
//   - entry -> arity k from SYSCALL_DEFINEk(name, …) across the kernel tree.
//   - musl site arity != k  =>  MISMATCH (latent kernel panic if the syscall
//     is compiled in). Also warns when a wired syscall's DEFINE takes a raw
//     64-bit param (loff_t/u64/…): on wasm32 that's an i64 in the signature,
//     so even an arity-matching i32 call site would trap (the sys_wasm32_*
//     overwrites exist to split those).
//
// Usage (sources only — NO toolchain build needed; ~30s of clones):
//   scripts/linux-audit/fetch-trees.sh        # pinned clones + pc patches -> .trees/
//   bun scripts/linux-audit/syscall-arity.mjs # or: MUSL_SRC=… KERNEL_SRC=… bun …
// Exit 1 on any non-allowlisted mismatch. Confirm a finding in-guest with:
//   PROBE_CMDS='<repro>' bun scripts/linux-demo/probe.mjs   (panic => exit 2)
import { evaluateCppExpression } from "./cpp-expression.mjs";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const MUSL = resolve(process.env.MUSL_SRC || join(here, ".trees/musl"));
const KERNEL = resolve(process.env.KERNEL_SRC || join(here, ".trees/kernel"));
for (const [label, dir, probe] of [
  ["musl", MUSL, "arch/wasm/bits/syscall.h.in"],
  ["kernel", KERNEL, "scripts/syscall.tbl"],
]) {
  if (!existsSync(join(dir, probe))) {
    console.error(`missing ${String(label)} tree at ${String(dir)} (no ${String(probe)}).`);
    console.error("Run scripts/linux-audit/fetch-trees.sh first, or set MUSL_SRC/KERNEL_SRC.");
    process.exit(2);
  }
}

// Mismatches that are understood and deliberately accepted, keyed
// "name@musl-arity". Add entries with a comment explaining WHY each is safe.
// A finding moves here only after it's CONFIRMED safe in a real boot — the
// kernel signature-mismatch trap is real (verified: stdio append-mode fcntl
// below traps __wasm_syscall_2), so the default for an un-triaged mismatch is
// "assume panic until a boot says otherwise".
const ALLOWLIST = new Map([
  // fork(2) -> _Fork() -> __syscall(SYS_clone, SIGCHLD, 0). clone is in the
  // clone/exec family the port threads through the host (ret_from_fork +
  // __libc_clone_callback in runtime/kernel-worker.js), not a plain typed
  // table dispatch — confirmed safe in-guest (fork+exec is the most-exercised
  // path: scripts/linux-demo/{exec,multitty}.mjs, and a direct probe of
  // `ls` / fork loops shows no panic). See docs/linux.md "Known guest gaps".
  ["clone@2", "fork's 2-arg SYS_clone; clone is host-threaded, not table-dispatched"],
]);

/** @param {string} p */
const read = (p) => readFileSync(p, "utf8");
/** @param {string} dir @param {string[]} exts @param {string[]} out @returns {string[]} */
const walk = (dir, exts, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
};
// Strip C comments, preserving newlines so line numbers survive.
/** @param {string} src */
const stripComments = (src) =>
  src.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    /** @param {string} m */ (m) => m.replace(/[^\n]/g, " "),
  );

// ── mini-cpp ────────────────────────────────────────────────────────────────
// Both number tables hide behind preprocessor guards that MUST be honored:
// musl's arch/wasm/bits/syscall.h.in defines the time32 syscall names only
// under `#if __SIZEOF_LONG__ == 8` (so wasm32 musl really uses the _time64
// numbers), and the kernel's include/uapi/asm-generic/unistd.h picks entry
// points via __BITS_PER_LONG / __ARCH_WANT_* / __SC_3264. Tiny evaluator:
// #if/#ifdef/#ifndef/#elif/#else/#endif, object-like #define/#undef,
// defined(X), ==, &&, ||, !. Unknown identifiers evaluate to 0 (cpp rules).
/** @param {string} src @param {Record<string,string>} initialDefines */
function miniCpp(src, initialDefines) {
  const defines = new Map(Object.entries(initialDefines));
  /** @param {string} expr */
  const evalExpr = (expr) => {
    let e = expr.replace(
      /defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g,
      /** @param {string} _ @param {string | undefined} a @param {string | undefined} b */ (
        _,
        a,
        b,
      ) => (defines.has(a || b || "") ? "1" : "0"),
    );
    for (let i = 0; i < 8; i++) {
      const e2 = e.replace(/\b[A-Za-z_]\w*\b/g, (id) => {
        const v = defines.get(id);
        return v === undefined || v === "" ? "0" : v;
      });
      if (e2 === e) break;
      e = e2;
    }
    if (!/^[\d\s()&|!=<>+\-*]*$/.test(e)) return false;
    try {
      return evaluateCppExpression(e);
    } catch {
      return false;
    }
  };
  const out = [];
  /** @type {{active:boolean,taken:boolean}[]} */
  const stack = []; // { active, taken } per #if level
  const live = () => stack.every((f) => f.active);
  for (const raw of stripComments(src).replace(/\\\n/g, " ").split("\n")) {
    const d = raw.match(/^\s*#\s*(\w+)\s*(.*)$/);
    if (!d) {
      if (live()) out.push(raw);
      continue;
    }
    const [, dir, rest] = d;
    if (dir === "if" || dir === "ifdef" || dir === "ifndef") {
      let cond;
      if (dir === "if") cond = evalExpr(rest);
      else cond = defines.has(rest.trim().split(/\s/)[0]) === (dir === "ifdef");
      stack.push({ active: cond, taken: cond });
    } else if (dir === "elif") {
      const f = stack.at(-1);
      if (!f) throw new Error(`Unmatched #${dir}`);
      f.active = !f.taken && evalExpr(rest);
      f.taken ||= f.active;
    } else if (dir === "else") {
      const f = stack.at(-1);
      if (!f) throw new Error(`Unmatched #${dir}`);
      f.active = !f.taken;
      f.taken = true;
    } else if (dir === "endif") stack.pop();
    else if (live() && dir === "define") {
      const dm = rest.match(/^(\w+)(\([^)]*\))?\s*(.*)$/);
      if (dm && !dm[2]) defines.set(dm[1], dm[3].trim()); // object-like only
      if (live()) out.push(raw); // keep for the emission-macro scan
    } else if (live() && dir === "undef") defines.delete(rest.trim().split(/\s/)[0]);
  }
  return { text: out.join("\n"), defines };
}
/** @param {Map<string,string>} defines @param {string | undefined} val @param {number} depth @returns {number | undefined} */
const resolveNum = (defines, val, depth = 0) => {
  if (depth > 8 || val === undefined) return undefined;
  const v = val.trim().replace(/^\(|\)$/g, "");
  if (/^\d+$/.test(v)) return Number(v);
  if (/^[A-Za-z_]\w*$/.test(v)) return resolveNum(defines, defines.get(v), depth + 1);
  const sum = v.match(/^(\w+)\s*\+\s*(\d+)$/); // e.g. __NR_arch_specific_syscall + n
  if (sum) {
    const base = resolveNum(defines, sum[1], depth + 1);
    return base === undefined ? undefined : base + Number(sum[2]);
  }
  return undefined;
};

// ── 1. musl: SYS_name -> syscall number ─────────────────────────────────────
// wasm32: long is 4 bytes, so the `#if __SIZEOF_LONG__ == 8` time32-name
// block is OUT and internal/syscall.h's `SYS_x -> SYS_x_time64` aliases apply.
const muslCpp = miniCpp(read(join(MUSL, "arch/wasm/bits/syscall.h.in")), {
  __SIZEOF_LONG__: "4",
});
/** @type {Map<string,number>} */
const sysnum = new Map();
for (const [k, v] of muslCpp.defines) {
  const n = resolveNum(muslCpp.defines, v);
  if (n === undefined) continue;
  if (k.startsWith("__NR_")) sysnum.set(k.slice(5), n);
  else if (k.startsWith("SYS_")) sysnum.set(k.slice(4), n); // e.g. SYS__llseek
}
// Aliases (#define SYS_a SYS_b) from internal/syscall.h — e.g. the time64
// block (SYS_futex -> SYS_futex_time64) and the legacy 16-bit fixups. Apply
// only when the alias target exists and the name isn't a real syscall here.
for (const m of read(join(MUSL, "src/internal/syscall.h")).matchAll(
  /^#define\s+SYS_(\w+)\s+SYS_(\w+)\s*$/gm,
)) {
  const target = sysnum.get(m[2]);
  if (!sysnum.has(m[1]) && target !== undefined) sysnum.set(m[1], target);
}

// ── 2. musl: scan call sites ────────────────────────────────────────────────
// Matches __syscall / __syscallN / __syscall_cp / __syscall_cpN / syscall /
// syscall_cp / socketcall / socketcall_cp / __socketcall / __socketcall_cp.
// All of these resolve to a __syscallN typed import where N is the literal
// argument count (socketcall* prepends SYS_ to its first arg).
const SITE_RE =
  /\b(__socketcall_cp|__socketcall|socketcall_cp|socketcall|__syscall_cp|__syscall|syscall_cp|syscall)([0-6]?)\s*\(/g;
// On wasm32 these expand to TWO long args (syscall_arch.h __SYSCALL_LL_E).
const LL2_RE = /^__SYSCALL_LL_(E|O|PRW)\s*\(/;

/** @param {string} s */
function splitTopLevel(s) {
  const args = [];
  let depth = 0,
    cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      args.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) args.push(cur.trim());
  return args;
}

// musl's per-arch override dirs (src/<area>/<arch>/) — only wasm's are built.
const FOREIGN_ARCH = new Set([
  "aarch64",
  "arm",
  "i386",
  "loongarch64",
  "m68k",
  "microblaze",
  "mips",
  "mips64",
  "mipsn32",
  "or1k",
  "powerpc",
  "powerpc64",
  "riscv32",
  "riscv64",
  "s390x",
  "sh",
  "x32",
  "x86_64",
]);

// Blank out branches behind guards we can decide: conditions that mention a
// SYS_* / __NR_* name are evaluated against the wasm syscall map (so e.g.
// lseek.c's `#ifdef SYS__llseek` else-branch is recognized as dead code);
// every other condition is left transparent — both branches get scanned,
// which can only over-report, never miss a live site.
/** @param {string} text */
function blankDeadSysBranches(text) {
  const out = [];
  /** @type {{state:string,taken:boolean,maybeTaken:boolean}[]} */
  const stack = []; // 'live' | 'dead' | 'transparent'
  /** @param {string} s */
  const hasSys = (s) => /\b(SYS_|__NR_)\w+/.test(s);
  /** @param {string} cond */
  const evalSys = (cond) => {
    const e = cond
      .replace(
        /defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g,
        /** @param {string} _ @param {string | undefined} a @param {string | undefined} b */ (
          _,
          a,
          b,
        ) => {
          const n = (a || b || "").replace(/^SYS_/, "").replace(/^__NR_/, "");
          return sysnum.has(n) ? "1" : "0";
        },
      )
      .replace(
        /\b(?:SYS_|__NR_)(\w+)\b/g,
        /** @param {string} _ @param {string} n */ (_, n) => String(sysnum.get(n) ?? 0),
      );
    if (!/^[\d\s()&|!=<>+\-*]*$/.test(e)) return null;
    try {
      return evaluateCppExpression(e);
    } catch {
      return null;
    }
  };
  const dead = () => stack.some((f) => f.state === "dead");
  for (const line of text.split("\n")) {
    const d = line.match(/^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b\s*(.*)$/);
    if (!d) {
      out.push(dead() ? "" : line);
      continue;
    }
    const [, dir, rest] = d;
    if (dir === "if" || dir === "ifdef" || dir === "ifndef") {
      let state = "transparent";
      if (hasSys(rest)) {
        const cond = dir === "if" ? rest : `${dir === "ifndef" ? "!" : ""}defined(${rest.trim()})`;
        const v = evalSys(cond);
        if (v !== null) state = v ? "live" : "dead";
      }
      stack.push({ state, taken: state === "live", maybeTaken: state === "transparent" });
    } else if (dir === "elif" || dir === "else") {
      const f = stack.at(-1);
      if (f) {
        if (f.taken)
          f.state = "dead"; // an earlier branch was definitely taken
        else {
          let st = "transparent";
          if (dir === "elif" && hasSys(rest)) {
            const v = evalSys(rest);
            if (v !== null) st = v ? "live" : "dead";
          } else if (dir === "else" && !f.maybeTaken) st = "live";
          // an earlier transparent branch may have been the taken one — this
          // branch can be live too, so scan it (over-report, never miss):
          if (st === "live" && f.maybeTaken) st = "transparent";
          f.state = st;
          f.taken = st === "live";
          f.maybeTaken ||= st === "transparent";
        }
      }
    } else if (dir === "endif") stack.pop();
    out.push(""); // the directive line itself
  }
  return out.join("\n");
}

/** @typedef {{name:string,arity:number,file:string,line:number,via:string}} Site
 * @typedef {Site & {locs:string[]}} SiteGroup
 */
/** @type {Site[]} */
const sites = []; // { name, arity, file, line, via }
const dynamicSites = []; // first arg isn't a SYS_ literal (wrappers) — info
for (const file of walk(join(MUSL, "src"), [".c", ".h"]).concat(
  existsSync(join(MUSL, "crt")) ? walk(join(MUSL, "crt"), [".c", ".h"]) : [],
)) {
  const rel = relative(MUSL, file);
  if (rel.split("/").some((seg) => FOREIGN_ARCH.has(seg))) continue;
  const text = blankDeadSysBranches(stripComments(read(file)));
  for (const m of text.matchAll(SITE_RE)) {
    // Skip the dispatch-macro definitions themselves.
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    if (/^\s*#\s*define/.test(text.slice(lineStart, m.index))) continue;
    // Balanced-paren extraction of the argument list.
    let i = m.index + m[0].length,
      depth = 1,
      body = "";
    while (i < text.length && depth > 0) {
      const ch = text.charAt(i++);
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (!depth) break;
      }
      if (depth > 0) body += ch;
    }
    const line = text.slice(0, m.index).split("\n").length;
    const args = splitTopLevel(body);
    const head = args[0];
    if (head === undefined) continue;
    if (m[1] === undefined || m[2] === undefined) throw new Error("Missing syscall match capture");
    const isSocket = m[1].includes("socketcall");
    let name;
    if (isSocket) {
      if (!/^\w+$/.test(head)) {
        dynamicSites.push({ file: rel, line, head: m[0] + head });
        continue;
      }
      name = head;
    } else {
      const nm = head.match(/^SYS_(\w+)$/);
      if (!nm) {
        dynamicSites.push({ file: rel, line, head: m[0] + head });
        continue;
      }
      name = nm[1];
    }
    let arity = 0;
    for (const a of args.slice(1)) arity += LL2_RE.test(a) ? 2 : 1;
    if (m[2] !== "" && Number(m[2]) !== arity) {
      // Explicit __syscallN whose literal count disagrees with N — N wins
      // (that's the import actually linked), but flag it loudly.
      console.error(
        `NOTE ${rel}:${String(line)} explicit ${m[1]}${m[2]} called with ${String(arity)} args`,
      );
      arity = Number(m[2]);
    }
    sites.push({ name, arity, file: rel, line, via: m[1] + m[2] });
  }
}

// ── 3. kernel: number -> entry point ────────────────────────────────────────
// arch/wasm does NOT use scripts/syscall.tbl — its uapi/asm/unistd.h includes
// the legacy include/uapi/asm-generic/unistd.h directly (that's also what
// arch/wasm/kernel/syscall_table.c expands into sys_call_table). Replay that
// include with wasm32's defines and expand the emission macros:
//   __SYSCALL(nr, entry)                       -> entry
//   __SC_COMP(nr, entry, compat)               -> entry   (no __SYSCALL_COMPAT)
//   __SC_3264(nr, entry32, entry64)            -> entry32 (__BITS_PER_LONG=32)
//   __SC_COMP_3264(nr, e32, e64, comp)         -> e32
// arch/wasm/include/uapi/asm/unistd.h defines (32-bit branch):
const wasmUnistd = read(join(KERNEL, "arch/wasm/include/uapi/asm/unistd.h"));
const kCpp = miniCpp(
  wasmUnistd.replace(/^\s*#\s*include.*$/gm, "") +
    "\n" +
    read(join(KERNEL, "include/uapi/asm-generic/unistd.h")).replace(/^\s*#\s*include.*$/gm, ""),
  { __BITS_PER_LONG: "32" },
);
/** @type {Map<number,string>} */
const numToEntry = new Map(); // num -> sys_*
/** @type {Map<string,number>} */
const nameToNum = new Map(); // __NR name -> num (for the overwrite parse)
{
  /** @param {string} nrTok @param {string} entry */
  const reg = (nrTok, entry) => {
    const num = resolveNum(kCpp.defines, nrTok);
    if (num === undefined) return;
    numToEntry.set(num, entry);
    if (nrTok.startsWith("__NR_")) nameToNum.set(nrTok.slice(5), num);
  };
  for (const m of kCpp.text.matchAll(
    /\b(__SYSCALL|__SC_COMP|__SC_3264|__SC_COMP_3264)\s*\(\s*(\w+)\s*,\s*(\w+)\s*(?:,\s*(\w+)\s*)?(?:,\s*(\w+)\s*)?\)/g,
  )) {
    const [, macro, nrTok, a] = m;
    if (nrTok === "x" || nrTok === "_nr") continue; // the macro #defines themselves
    reg(nrTok, a); // every variant's first entry arg is the 32-bit native one
    void macro;
  }
}
// wasm32 overwrites: __SYSCALL(__NR_x, sys_wasm32_x) in syscall_table.c.
// (__NR_truncate64 etc. resolve through the __NR3264_* aliases in unistd.h.)
for (const m of stripComments(read(join(KERNEL, "arch/wasm/kernel/syscall_table.c"))).matchAll(
  /__SYSCALL\(\s*(__NR_\w+),\s*(\w+)\)/g,
)) {
  const num = resolveNum(kCpp.defines, m[1]) ?? nameToNum.get(m[1].replace(/^__NR_/, ""));
  if (num !== undefined) numToEntry.set(num, m[2]);
}

// COND_SYSCALL(name): the entry is a weak alias that the linker resolves to
// sys_ni_syscall UNLESS the controlling CONFIG is set (so the feature is
// compiled in). When it's ni, traps.c short-circuits to -ENOSYS *before* the
// typed call — so an arity mismatch on a compiled-out syscall is Class 2
// (dead, safe), but becomes a Class 3 panic the moment the CONFIG is enabled
// without also fixing the musl call site. Flag those distinctly.
const condSyscall = new Set();
for (const f of ["kernel/sys_ni.c", "arch/wasm/kernel/sys_wasm.c"]) {
  const p = join(KERNEL, f);
  if (!existsSync(p)) continue;
  for (const m of read(p).matchAll(/\bCOND_SYSCALL\(\s*(\w+)\s*\)/g)) condSyscall.add(m[1]);
}

// ── 4. kernel: entry name -> SYSCALL_DEFINEk arity ──────────────────────────
/** @type {Map<string,Set<number>>} */
const kernArity = new Map(); // bare name -> Set(k)
/** @type {Map<string,boolean>} */
const kern64 = new Map(); // bare name -> true if any DEFINE has a raw 64-bit param
const DEF_RE = /\bSYSCALL_DEFINE([0-6])\(\s*(\w+)\s*([\s\S]*?)\)\s*\n?\s*\{/g;
for (const file of walk(KERNEL, [".c"])) {
  const text = read(file);
  if (!text.includes("SYSCALL_DEFINE")) continue;
  for (const m of stripComments(text).matchAll(DEF_RE)) {
    const [, k, name, params] = m;
    const arities = kernArity.get(name) ?? new Set();
    arities.add(Number(k));
    kernArity.set(name, arities);
    // params are (type, name) pairs; a raw (non-pointer) 64-bit scalar type
    // is an i64 in the wasm signature — uncallable from the all-i32
    // __wasm_syscall_N dispatch even when the arity matches.
    const parts = splitTopLevel(params.replace(/^\s*,/, ""));
    for (let p = 0; p < parts.length; p += 2) {
      const type = parts[p] || "";
      if (/\b(loff_t|u64|__u64|s64|__s64|long\s+long)\b/.test(type) && !type.includes("*"))
        kern64.set(name, true);
    }
  }
}

// ── 5. cross-check ──────────────────────────────────────────────────────────
// Group identical (name, arity) sites.
/** @type {Map<string,SiteGroup>} */
const groups = new Map();
for (const s of sites) {
  const key = `${s.name}@${String(s.arity)}`;
  const group = groups.get(key) ?? { ...s, locs: [] };
  group.locs.push(`${s.file}:${String(s.line)}`);
  groups.set(key, group);
}

const mismatches = [],
  condMismatch = [],
  allowlisted = [],
  notWired = [],
  noNumber = [],
  unknownEntry = [],
  warn64 = [],
  time32 = [];
let okCount = 0;
for (const g of [...groups.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  const num = sysnum.get(g.name);
  if (num === undefined) {
    noNumber.push(g);
    continue;
  }
  const entry = numToEntry.get(num);
  if (!entry || entry === "sys_ni_syscall") {
    notWired.push({ ...g, num });
    continue;
  }
  if (entry.endsWith("_time32")) {
    // Wired to a time32 entry point, which is only built under
    // CONFIG_COMPAT_32BIT_TIME (=n here) — COND_SYSCALL weak-aliases it to
    // sys_ni_syscall, so this is -ENOSYS at runtime. musl only reaches these
    // sites when the corresponding _time64 syscall returned -ENOSYS first.
    time32.push({ ...g, num, entry });
    continue;
  }
  const bare = entry.replace(/^sys_/, "");
  const arities = kernArity.get(bare);
  if (!arities) {
    unknownEntry.push({ ...g, num, entry });
    continue;
  }
  if (!arities.has(g.arity)) {
    const rec = { ...g, num, entry, kernel: [...arities].join("/"), cond: condSyscall.has(bare) };
    if (ALLOWLIST.has(`${g.name}@${String(g.arity)}`)) allowlisted.push(rec);
    else if (rec.cond) condMismatch.push(rec);
    else mismatches.push(rec);
  } else {
    okCount++;
    if (kern64.get(bare)) warn64.push({ ...g, num, entry });
  }
}

/** @param {SiteGroup} g @param {string} extra */
const fmt = (g, extra = "") =>
  `  ${g.name} — musl calls with ${String(g.arity)} arg(s)${extra}\n` +
  g.locs.map((l) => `      ${l}`).join("\n");

console.log(`musl call sites: ${String(sites.length)} (${String(groups.size)} unique name+arity)`);
console.log(
  `kernel: ${String(numToEntry.size)} table slots, ${String(kernArity.size)} SYSCALL_DEFINE names\n`,
);

console.log(
  `── ACTIVE MISMATCHES (syscall is compiled in -> reachable kernel panic): ${String(mismatches.length)}`,
);
for (const g of mismatches)
  console.log(fmt(g, `, kernel ${g.entry} is SYSCALL_DEFINE${g.kernel} [nr ${String(g.num)}]`));

console.log(
  `\n── COND_SYSCALL mismatches (compiled out now -> ENOSYS; PANIC if the CONFIG is enabled without fixing the musl arity): ${String(condMismatch.length)}`,
);
for (const g of condMismatch)
  console.log(
    fmt(
      g,
      `, kernel ${g.entry} is SYSCALL_DEFINE${g.kernel} but COND_SYSCALL-gated [nr ${String(g.num)}]`,
    ),
  );

if (allowlisted.length) {
  console.log(
    `\n── allowlisted mismatches (accepted, see ALLOWLIST): ${String(allowlisted.length)}`,
  );
  for (const g of allowlisted) console.log(fmt(g, `, kernel SYSCALL_DEFINE${g.kernel}`));
}

console.log(
  `\n── 64-bit-param syscalls reached with matching arity (verify types!): ${String(warn64.length)}`,
);
for (const g of warn64) console.log(fmt(g, ` -> ${g.entry} has a raw 64-bit param`));

console.log(
  `\n── wired to a *_time32 entry (compiled out: COMPAT_32BIT_TIME=n -> ENOSYS; safe): ${String(time32.length)}`,
);
for (const g of time32)
  console.log(
    `  ${g.name}@${String(g.arity)} -> ${g.entry} [nr ${String(g.num)}] (${String(g.locs.length)} site(s))`,
  );

console.log(
  `\n── not wired for wasm32 (-ENOSYS at runtime; safe — Class 2): ${String(notWired.length)}`,
);
for (const g of notWired)
  console.log(
    `  ${g.name}@${String(g.arity)} [nr ${String(g.num)}] (${String(g.locs.length)} site(s))`,
  );

console.log(`\n── no wasm syscall number (dead #ifdef code on wasm): ${String(noNumber.length)}`);
console.log("  " + noNumber.map((g) => `${g.name}@${String(g.arity)}`).join(", "));

if (unknownEntry.length) {
  console.log(
    `\n── kernel entry not found via SYSCALL_DEFINE (triage manually): ${String(unknownEntry.length)}`,
  );
  for (const g of unknownEntry) console.log(fmt(g, ` -> ${g.entry} [nr ${String(g.num)}]`));
}

console.log(
  `\n── dynamic-nr sites (wrappers; nr not a SYS_ literal — info): ${String(dynamicSites.length)}`,
);
for (const d of dynamicSites)
  console.log(`      ${d.file}:${String(d.line)}  ${d.head.replace(/\s+/g, " ")}(…)`);

console.log(`\nOK (arity matches a wired SYSCALL_DEFINE): ${String(okCount)}`);
process.exit(mismatches.length ? 1 : 0);
