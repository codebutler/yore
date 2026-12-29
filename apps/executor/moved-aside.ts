// Files the engine has moved aside. To give a file its first type or resource
// fork the engine renames it to a name of its own (a1b2-c3d4-e5f6-0718), writes a
// new file under the old name, copies, and deletes the one it moved. When it does
// not get to the delete, the user's file lies there under that name. So before
// each such rename a note is written, outside the page's memory, and what is
// still there when the Mac is off, or at the next start after the page was closed
// midway, goes back to its name, or beside it when the name is taken. Nothing is
// deleted or replaced for it.
//
// A file of the user's may be called like that. Only a file with a note is moved,
// and only while it is the same file; a rename that is not followed by a new file
// under the old name was a program's own, and its note goes. When nothing at all
// follows it, the Mac was ended there, and the file gets its name back.

/** What the engine calls a file while it makes its new form, in the same folder. */
const ENGINE_NAME = /^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/;

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** One file, by the path it is at now. */
interface Note {
  /** The path it had. */
  readonly was: string;
  /** The file's id, when it has one that can be written down. */
  readonly id?: string | number;
  /** The page it was moved in. */
  readonly page: string;
}
type Notes = Record<string, Note>;

/** Where the notes are kept: one text, null for none. */
export interface NoteStore {
  read(): string | null;
  write(text: string | null): void;
}

/** The file operations that put a file back. */
export interface AsideFiles {
  stat(path: string): Promise<{ id?: unknown; type?: string } | null>;
  move(from: string, to: string, opts: { overwrite: boolean }): Promise<unknown>;
}

/** A file that is back. */
export interface PutBack {
  /** What it was called. */
  readonly name: string;
  /** What it is called now: another name when its own was taken. */
  readonly now: string;
}

function parseNotes(text: string | null): Notes {
  const notes: Notes = {};
  let all: unknown = null;
  try {
    all = JSON.parse(text ?? "null");
  } catch {
    // not ours
  }
  if (typeof all !== "object" || all === null) return notes;
  for (const [at, note] of Object.entries(all as Record<string, unknown>)) {
    if (typeof note !== "object" || note === null) continue;
    const { was, id, page } = note as Record<string, unknown>;
    if (typeof was !== "string" || typeof page !== "string") continue;
    notes[at] = {
      was,
      page,
      ...((typeof id === "string" || typeof id === "number") && { id }),
    };
  }
  return notes;
}

export class MovedAside {
  readonly #store: NoteStore;
  readonly #page: string;
  /** This Mac's, also when the store takes nothing. */
  readonly #own = new Map<string, Note>();
  /** Moved a moment ago, with no new file under its old name yet. */
  #fresh: string | null = null;

  constructor(store: NoteStore = { read: () => null, write: () => {} }, page = "") {
    this.#store = store;
    this.#page = page;
  }

  /** Before a file is renamed: notes it when the engine is moving it aside. */
  before(from: string, to: string, id: unknown): void {
    if (!ENGINE_NAME.test(nameOf(to)) || ENGINE_NAME.test(nameOf(from))) return;
    this.#own.set(to, {
      was: from,
      page: this.#page,
      ...((typeof id === "string" || typeof id === "number") && { id }),
    });
    this.#fresh = to;
    this.#save(to);
  }

  /** The path the file at `path` had before it was moved aside, else its own. */
  origin(path: string): string {
    return this.#own.get(path)?.was ?? path;
  }

  /** The file at `path` is gone, or has another name. */
  forget(path: string): void {
    if (this.#fresh === path) this.#fresh = null;
    if (this.#own.delete(path)) this.#save(path);
  }

  /** Something is about to happen at `path`. What the engine does first after it
   *  has moved a file aside is to make the new one. */
  next(path: string): void {
    if (this.#fresh === null) return;
    if (this.origin(this.#fresh) === path) this.#fresh = null;
    else this.forget(this.#fresh);
  }

  /** Puts back what this Mac left aside in `dir`. */
  async putBack(files: AsideFiles, dir: string): Promise<PutBack[]> {
    this.#fresh = null;
    const here = [...this.#own].filter(([at]) => at.startsWith(dir === "/" ? "/" : `${dir}/`));
    return this.#putBack(files, here);
  }

  /** Puts back what earlier pages left aside. Before the Mac starts. */
  async putBackEarlier(files: AsideFiles): Promise<PutBack[]> {
    const all = Object.entries(parseNotes(this.#store.read()));
    return this.#putBack(
      files,
      all.filter(([, { page }]) => page !== this.#page),
    );
  }

  async #putBack(files: AsideFiles, notes: [string, Note][]): Promise<PutBack[]> {
    const done: PutBack[] = [];
    for (const [at, { was, id }] of notes) {
      try {
        const it = await files.stat(at);
        if (it && it.type !== "folder" && (id === undefined || it.id === id)) {
          const to = await freeBeside(files, was);
          await files.move(at, to, { overwrite: false });
          done.push({ name: nameOf(was), now: nameOf(to) });
        }
        this.#own.delete(at);
        this.#save(at);
      } catch (error) {
        console.warn("[executor] still under the engine's name:", at, was, error); // the next page tries
      }
    }
    return done;
  }

  /** Writes down what is known of `at`, beside the notes of others. */
  #save(at: string): void {
    const notes = parseNotes(this.#store.read());
    const own = this.#own.get(at);
    if (own) notes[at] = own;
    else Reflect.deleteProperty(notes, at);
    this.#store.write(Object.keys(notes).length ? JSON.stringify(notes) : null);
  }
}

/** `path`, or the first "Name (2)" beside it that is free. */
async function freeBeside(files: AsideFiles, path: string): Promise<string> {
  const [, stem = path, end = ""] = /^(.*\/[^/]+)(\.[^./]+)$/.exec(path) ?? [];
  let free = path;
  for (let n = 2; await files.stat(free); n += 1) free = `${stem} (${String(n)})${end}`;
  return free;
}
