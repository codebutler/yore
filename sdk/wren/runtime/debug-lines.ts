import { defined } from "../invariants.ts";
// A running project's lines as the debugger sees them (F18). The project
// compiles as ONE text (projectSource): the forms' generated base classes,
// then every module, UserControl and form. Breakpoints are set per file and
// must become lines of that text; stops arrive in that text's numbering and
// must become a file and its own line. Wrench's Run (runtime.ts) and a
// program a test drives under Debug Test (testing/program-host.ts) share this
// mapping, so a breakpoint means the same line in both. Run adds Edit and
// Continue's swap windows: a form's class compiled again on fresh lines.

import type { WrenDebugFrame, WrenDebugPause } from "../types.ts";
import { locateLine, type SourceUnit } from "./project-model.ts";
import { isLibraryModule, locateLibraryLine, type Library } from "./libraries.ts";
import type { RunFrame, RunPause } from "./runtime.ts";

/** Lines an Edit and Continue swap compiled a file's class at. */
export interface SwapWindow {
  readonly unit: string;
  /** Its first line in the program's numbering. */
  readonly start: number;
  /** One past its last. */
  readonly end: number;
}

/** What maps a running program's lines to its files. */
export interface ProgramLines {
  /** The project's files in its combined text (projectSource's units). */
  readonly units: readonly SourceUnit[];
  /** Edit and Continue's swaps, oldest first (Run only). */
  readonly swaps?: readonly SwapWindow[];
  /** The library projects it imports, by module name (absolute path). */
  readonly libraries?: ReadonlyMap<string, Library>;
}

/** A combined-text line as `{ unit, line }` of one form or module; null for
 *  a line no file owns (a form's generated base class). */
export function placeLine(
  lines: ProgramLines,
  line: number | null,
): { unit: string; line: number } | null {
  if (line === null) return null;
  const swaps = lines.swaps ?? [];
  for (let i = swaps.length - 1; i >= 0; i--) {
    const w = defined(swaps[i], "required swaps[i]");
    if (line >= w.start && line < w.end) return { unit: w.unit, line: line - w.start + 1 };
  }
  const at = locateLine(lines.units, line);
  return at ? { unit: at.unit.id, line: at.line } : null;
}

/** A file's line as lines of the running program: the project's text and
 *  every class Edit and Continue has swapped in for it. Calls made since a
 *  swap run the newest; a call already running when it happened runs an
 *  older one to its end. Empty when the file is not in the program. */
export function unitLines(lines: ProgramLines, unit: string, line: number): number[] {
  const out: number[] = [];
  const u = lines.units.find((candidate) => candidate.id === unit);
  if (u && line >= 1 && line <= u.lineCount) out.push(u.startLine + line - 1);
  for (const w of lines.swaps ?? [])
    if (w.unit === unit && line >= 1 && line <= w.end - w.start) out.push(w.start + line - 1);
  return out;
}

/** Per-file breakpoints as the program's lines (files it does not have — a
 *  test file — are skipped), plus `extra` lines already in its numbering. */
export function breakpointLines(
  lines: ProgramLines,
  byUnit: ReadonlyMap<string, readonly number[]>,
  extra: readonly number[] = [],
): number[] {
  const set = new Set<number>();
  for (const [unit, list] of byUnit)
    for (const line of list) for (const at of unitLines(lines, unit, line)) set.add(at);
  for (const at of extra) set.add(at);
  return [...set];
}

/** A stop in the program's numbering as break mode shows it: each frame's
 *  file and line, library code (Wren's, the prelude's, a form's generated
 *  base class) marked, a frame in an imported project placed there. */
export function runPauseOf(lines: ProgramLines, p: WrenDebugPause): RunPause {
  const frames = p.frames.map((f, index): RunFrame => {
    const at = f.library ? null : placeLine(lines, f.line);
    const lib = isLibraryModule(f.module) ? lines.libraries?.get(f.module) : undefined;
    const inLib = lib ? locateLibraryLine(lib, f.line) : null;
    // A line of the project's text that is no unit's — a form's generated
    // base class (projectSource's prefix) — is library code to the user.
    const library = f.library || (!at && !inLib);
    return {
      index,
      function: f.function,
      unit: at?.unit ?? null,
      line: inLib?.line ?? at?.line ?? f.line,
      library,
      ...(lib && inLib
        ? {
            imported: {
              path: lib.path,
              title: lib.title,
              moduleId: inLib.moduleId,
              module: inLib.module,
            },
          }
        : {}),
      variables: f.variables,
    };
  });
  const at = placeLine(lines, p.line);
  return {
    reason: p.reason,
    ...(p.message !== undefined ? { message: p.message } : {}),
    unit: at?.unit ?? null,
    line: at?.line ?? p.line,
    frames,
    globals: p.globals,
  };
}

/** "Contacts › Contacts, line 12" when the innermost frame anyone wrote is
 *  in an imported library, else null. */
export function libraryFrame(
  lines: ProgramLines,
  frames: readonly WrenDebugFrame[],
): string | null {
  const written = frames.find((f) => f.module === "main" || isLibraryModule(f.module));
  if (!written || !isLibraryModule(written.module)) return null;
  const lib = lines.libraries?.get(written.module);
  const at = lib ? locateLibraryLine(lib, written.line) : null;
  return at
    ? `${defined(lib, "lib must exist").title} › ${at.module}, line ${String(at.line)}`
    : written.module;
}

/** A step that landed in a form's generated base class — lines of the
 *  project's text no file owns — steps on (Step Into), as the engine does
 *  through the bootstrap's lines, until it reaches the program's own. */
export function stepsOn(lines: ProgramLines, raw: WrenDebugPause, pause: RunPause): boolean {
  return pause.reason === "step" && pause.unit === null && !libraryFrame(lines, raw.frames);
}

/** An error stopping in a form's generated base class: one passing through
 *  it (a show whose Load failed: the Load's own error stopped already, at
 *  its line) is not the program's to stop at, as the glue never is. */
export function passesThrough(lines: ProgramLines, raw: WrenDebugPause, pause: RunPause): boolean {
  return pause.reason === "error" && pause.unit === null && !libraryFrame(lines, raw.frames);
}
