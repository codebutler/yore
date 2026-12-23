// Printing for other programs (`org.freedesktop.impl.portal.Print`). A program
// asks first how to print, makes its pages for that, and hands over a PDF of
// them; or it hands over a PDF it has, and the user is asked then.
import { closeSync, fstat, read as readFile } from "node:fs";
import { promisify } from "node:util";
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { COMMON_PAPERS, paperLabel, paperSize } from "../../../sdk/platform/papers.ts";
import type { PrintChoice, PrintingHost } from "../../../sdk/platform/printing.ts";
import type { PrintAnswer, PrintRequest } from "../linux-programs/print-dialog/index.ts";
import { CANCELLED, DONE, FAILED, NOTHING, runRequest } from "./portal-request.ts";

/** The longest document that is taken, and how long a program's file may take
 *  to be read. */
const MOST_BYTES = 512 * 1024 * 1024;
const READ_MS = 60_000;
/** Dialogs, and files of programs, open at once. A file counts until it is
 *  closed: one that does not answer holds a thread of the desktop's. */
const MOST_OPEN = 8;
/** Answers that wait for their document. */
const MOST_ANSWERS = 32;
const PART = 1024 * 1024;
/** Where a PDF says that it is one. */
const HEAD = 1024;

export interface PrintPortalOptions {
  /** Asks how to print; null when the user calls it off. */
  ask(
    request: PrintRequest,
    asker: { readonly parent: string; readonly app: string },
    closed: AbortSignal,
  ): Promise<PrintAnswer | null>;
  /** What the user knows program `app` as. */
  nameOf(app: string): string;
  /** Null while nothing prints here. */
  printing(): Pick<PrintingHost, "print"> | null;
  exists(path: string): Promise<boolean>;
  save(path: string, pdf: Uint8Array): Promise<unknown>;
  /** Tells the user that `title` was not printed or saved, and why. */
  failed(title: string, why: string): void;
}

const stat = promisify(fstat);
const part = (file: number, into: Uint8Array): Promise<number> =>
  new Promise((resolve, reject) => {
    readFile(file, into, 0, into.length, null, (error, length) => {
      if (error) reject(error);
      else resolve(length);
    });
  });

export interface GivenDocument {
  /** Fails when it is nothing that can be printed. */
  start(): Promise<void>;
  /** All of it. */
  read(): Promise<Uint8Array>;
  /** Closes the file once nothing reads it, and then does `over`. */
  close(over?: () => void): void;
}

/** A document a program hands over, from where `file` stands. The file is this
 *  one's from now on, whatever becomes of the call it came with. */
export function givenDocument(file: number, most = MOST_BYTES): GivenDocument {
  let isClosed = false;
  let under: Promise<unknown> = Promise.resolve();
  /** What reads the file is waited for before it is closed. */
  const using = <T>(work: () => Promise<T>): Promise<T> => {
    const made = under.then(work);
    under = made.catch(() => {});
    return made;
  };
  const fill = async (into: Uint8Array) => {
    let at = 0;
    while (at < into.length) {
      if (isClosed) throw new Error("The document was taken back.");
      const length = await part(file, into.subarray(at, at + PART));
      if (!length) break;
      at += length;
    }
    return into.subarray(0, at);
  };
  /** Its start, which says what it is, and how long it is at most. */
  const start = using(async () => {
    const about = await stat(file);
    // Only a file on a disk (or in memory) is read: another end, of a pipe,
    // could hold a thread for ever.
    if (!about.isFile()) throw new Error("The program gave no file to print.");
    if (about.size > most) throw new Error("The document is too large to be printed.");
    const head = await fill(new Uint8Array(Math.min(about.size, HEAD)));
    if (!new TextDecoder("latin1").decode(head).includes("%PDF-"))
      throw new Error("The program gave no PDF, the only kind that can be printed here.");
    return { head, size: about.size };
  });
  start.catch(() => {});
  return {
    start: async () => {
      await start;
    },
    read: () =>
      using(async () => {
        const { head, size } = await start;
        const whole = new Uint8Array(size);
        whole.set(head);
        const rest = await fill(whole.subarray(head.length));
        return whole.subarray(0, head.length + rest.length);
      }),
    close(over) {
      if (isClosed) return;
      isClosed = true;
      void under.then(() => {
        closeSync(file);
        over?.();
      });
    },
  };
}

/** What `reading` gives, if it does in time. */
async function within<T>(reading: Promise<T>): Promise<T> {
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reading,
      new Promise<never>((_, reject) => {
        late = setTimeout(() => {
          reject(new Error("The document takes too long to be read."));
        }, READ_MS);
      }),
    ]);
  } finally {
    clearTimeout(late);
  }
}

type Given = Readonly<Record<string, DBusValue | undefined>>;

/** The paper a program's page setup names, by its full name: GTK leaves out
 *  the size (`iso_a4`). Undefined for one that is not known. */
export function paperOf(name: string): string | undefined {
  if (paperSize(name)) return name;
  return name ? COMMON_PAPERS.find((each) => each.startsWith(`${name}_`)) : undefined;
}

/** What a program is told of the user's choice, to make its pages: it leaves
 *  out the pages that were not chosen, and the printer makes the copies. */
export function settingsOf(choice: PrintChoice): ReadonlyMap<string, Variant> {
  const { pages, paper, orientation, twoSided, color, copies } = choice;
  const size = paperSize(paper);
  const settings: Record<string, string> = {
    orientation,
    "paper-format": paper,
    ...(size ? { "paper-width": String(size.width), "paper-height": String(size.height) } : {}),
    "n-copies": String(copies),
    collate: "true",
    "use-color": String(color),
    duplex: { off: "simplex", "long-edge": "horizontal", "short-edge": "vertical" }[twoSided],
    "print-pages": pages ? "ranges" : "all",
    // Counted from 0 here.
    ...(pages
      ? {
          "page-ranges": pages
            .map(({ first, last }) =>
              first === last ? String(first - 1) : `${String(first - 1)}-${String(last - 1)}`,
            )
            .join(","),
        }
      : {}),
    "output-file-format": "pdf",
  };
  return new Map(Object.entries(settings).map(([key, value]) => [key, new Variant("s", value)]));
}

/** The page the program makes: the paper chosen, with the margins it asked
 *  for. */
export function pageSetupOf(choice: PrintChoice, asked: Given): ReadonlyMap<string, Variant> {
  const size = paperSize(choice.paper);
  const margin = (side: string) => {
    const value = asked[`Margin${side}`];
    // A quarter of an inch, which every printer leaves.
    return new Variant("d", typeof value === "number" && value >= 0 ? value : 6.35);
  };
  return new Map([
    ["Name", new Variant("s", choice.paper)],
    ["DisplayName", new Variant("s", paperLabel(choice.paper))],
    ["Width", new Variant("d", size?.width ?? 0)],
    ["Height", new Variant("d", size?.height ?? 0)],
    ["MarginTop", margin("Top")],
    ["MarginBottom", margin("Bottom")],
    ["MarginLeft", margin("Left")],
    ["MarginRight", margin("Right")],
    ["Orientation", new Variant("s", choice.orientation)],
  ]);
}

export function printPortal(
  bus: DBusConnection,
  options: PrintPortalOptions,
): { readonly interfaces: readonly DBusInterface[]; dispose(): void } {
  /** What the user said, for the document that comes after: once each.
   *  `isNew`: no file was there then, and nothing is replaced. */
  const answers = new Map<
    number,
    PrintAnswer & { readonly app: string; readonly name: string; readonly isNew: boolean }
  >();
  let last = 0;
  let open = 0;
  /** Counts one more of what is open; gives what counts it off. */
  const opened = () => {
    if (open >= MOST_OPEN) throw new Error("Too many documents are printed at once.");
    open++;
    let isOver = false;
    return () => {
      if (!isOver) open--;
      isOver = true;
    };
  };
  /** Documents are read and handed on one after the other: only one of them
   *  is in memory. */
  let line: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const mine = line.then(work);
    line = mine.catch(() => {});
    return mine;
  };

  // The title a program gives is its dialog's ("Print"), not the document's.
  const nameOf = (app: DBusValue | undefined) =>
    text(app) ? `Document from ${options.nameOf(text(app))}` : "Document";

  /** Prints or saves a document as the user said. `made`: for that choice, so
   *  that it has only the pages chosen. */
  async function carryOut(
    pdf: Uint8Array,
    name: string,
    answer: PrintAnswer,
    { made, isNew }: { readonly made: boolean; readonly isNew: boolean },
  ) {
    const { choice, path } = answer;
    if (path !== null) {
      if (isNew && (await options.exists(path)))
        throw new Error(`Another file is at ${path} by now. Print it again to choose.`);
      await options.save(path, pdf);
    }
    const host = options.printing();
    if (!host) {
      if (path !== null) return;
      throw new Error("Nothing prints on this computer: CUPS does not run.");
    }
    // A choice of a PDF is remembered, too.
    await host.print(pdf, name, made ? { ...choice, pages: null } : choice, { fits: !made });
  }

  const interfaces: readonly DBusInterface[] = [
    {
      name: "org.freedesktop.impl.portal.Print",
      methods: {
        PreparePrint: {
          in: "osssa{sv}a{sv}a{sv}",
          out: "ua{sv}",
          call([handle, app, parent, , given, page]) {
            const settings = properties(given);
            const setup = properties(page);
            return runRequest(bus, handle, "printing", async (closed) => {
              const name = text(settings["output-basename"]) || nameOf(app);
              const paper = paperOf(text(setup["Name"]) || text(settings["paper-format"]));
              const lies = text(setup["Orientation"]) || text(settings["orientation"]);
              const over = opened();
              const answer = await options
                .ask(
                  {
                    id: text(handle),
                    name,
                    isMade: false,
                    ...(lies
                      ? { orientation: lies.endsWith("landscape") ? "landscape" : "portrait" }
                      : {}),
                    ...(paper ? { paper } : {}),
                  },
                  { parent: text(parent), app: text(app) },
                  closed,
                )
                .finally(over);
              if (!answer || closed.aborted) return [CANCELLED, NOTHING];
              const isNew = answer.path !== null && !(await options.exists(answer.path));
              const token = ++last;
              answers.set(token, { ...answer, app: text(app), name, isNew });
              // One that never prints is forgotten at last.
              for (const old of answers.keys())
                if (old <= token - MOST_ANSWERS) answers.delete(old);
              return [
                DONE,
                new Map([
                  ["settings", new Variant("a{sv}", settingsOf(answer.choice))],
                  ["page-setup", new Variant("a{sv}", pageSetupOf(answer.choice, setup))],
                  ["token", new Variant("u", token)],
                ]),
              ];
            });
          },
        },
        Print: {
          in: "osssha{sv}",
          out: "ua{sv}",
          call([handle, app, parent, , index, given], message) {
            return runRequest(bus, handle, "printing", async (closed) => {
              // Taken out of the message: whoever closes the request does not
              // close what is still read.
              const [file] = message.files?.splice(number(index), 1) ?? [];
              const token = number(properties(given)["token"]);
              const known = answers.get(token);
              // Another program's answer is not this one's.
              const said = known?.app === text(app) ? known : null;
              if (said) answers.delete(token);
              const name = said?.name ?? nameOf(app);
              const document = file === undefined ? null : givenDocument(file);
              let over = () => {};
              // Once the user has said yes it is printed, also when its program
              // takes the request back, or ends.
              let isAgreed = said !== null;
              try {
                if (!document) throw new Error("The program gave no file to print.");
                over = opened();
                await within(document.start());
                const answer =
                  said ??
                  (await options.ask(
                    { id: text(handle), name, isMade: true },
                    { parent: text(parent), app: text(app) },
                    closed,
                  ));
                if (!answer) return [CANCELLED, NOTHING];
                isAgreed = true;
                await inTurn(async () => {
                  const pdf = await within(document.read());
                  await carryOut(pdf, name, answer, {
                    made: said !== null,
                    isNew: said?.isNew ?? false,
                  });
                });
                return [DONE, NOTHING];
              } catch (error) {
                if (closed.aborted && !isAgreed) return [CANCELLED, NOTHING];
                console.warn("[portal] printing:", String(error));
                options.failed(name, error instanceof Error ? error.message : String(error));
                return [FAILED, NOTHING];
              } finally {
                document?.close(over);
              }
            });
          },
        },
      },
    },
  ];
  return {
    interfaces,
    dispose() {
      answers.clear();
    },
  };
}
