// The Program handle: the system's name for one running program, made by the
// program's embedder (a Wren VM's `createVM({ program })`, Wrench's run) and
// supplied to the binding of every host call that asks for one, like the
// caller's Window and AbortSignal. A script never passes or makes one.

/** What an embedder says about the program it runs. */
export interface ProgramSpec {
  /** Its name: a project's, a script's, a droplet's. */
  readonly title: string;
  /** The folder it lives in ("" when it has none). */
  readonly path: string;
  /** End it now: its embedder stops it (its VM is disposed). */
  end(): void;
}

let make: (spec: ProgramSpec) => Program;
let read: (program: Program) => ProgramSpec;

/**
 * A running program: what its embedder said about it. Scripts never hold one:
 * each call is given its caller's. (It generates as a value with no fields:
 * it never crosses, and its class carries the module's statics.)
 */
export class Program {
  static {
    make = (spec) => new Program(spec);
    read = (program) => program.#spec;
  }
  readonly #spec: ProgramSpec;
  private constructor(spec: ProgramSpec) {
    this.#spec = spec;
  }
}

/** The Program an embedder supplies for the program it runs. */
export function makeProgram(spec: ProgramSpec): Program {
  return make(spec);
}

/** What the embedder said about `program`. */
export function programSpec(program: Program): ProgramSpec {
  return read(program);
}
