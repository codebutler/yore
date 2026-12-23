// Printing for other programs (`org.freedesktop.impl.portal.Print`). A program
// asks first how to print, makes its pages for that, and hands over a PDF of
// them; or it hands over a PDF it has, and the user is asked then.
import { fstat, read as readFile } from "node:fs";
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
/** Files read at once: each holds one of the desktop's threads, however long
 *  it takes. */
const MOST_READS = 4;
/** Answers that wait for their document. */
const MOST_ANSWERS = 32;
const PART = 1024 * 1024;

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

/** What is in `file` from where it stands. Only a file on a disk (or in
 *  memory) is read: another end, of a pipe, could hold a thread for ever. */
export async function readDocument(file: number, most = MOST_BYTES): Promise<Uint8Array> {
  if (!(await stat(file)).isFile()) throw new Error("The program gave no file to print.");
  const parts: Uint8Array[] = [];
  let size = 0;
  const until = Date.now() + READ_MS;
  for (;;) {
    const into = new Uint8Array(PART);
    const length = await part(file, into);
    if (!length) break;
    size += length;
    if (size > most) throw new Error("The document is too large to be printed.");
    if (Date.now() > until) throw new Error("The document takes too long to be read.");
    parts.push(into.subarray(0, length));
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const each of parts) {
    whole.set(each, at);
    at += each.length;
  }
  if (!new TextDecoder("latin1").decode(whole.subarray(0, 1024)).includes("%PDF-"))
    throw new Error("The program gave no PDF, the only kind that can be printed here.");
  return whole;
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
  /** What the user said, for the document that comes after: once each. */
  const answers = new Map<number, PrintAnswer & { readonly app: string; readonly name: string }>();
  let last = 0;
  let reads = 0;
  const taken = async (file: number | undefined) => {
    if (file === undefined) throw new Error("The program gave no file to print.");
    if (reads >= MOST_READS) throw new Error("Too many documents are printed at once.");
    reads++;
    try {
      return await readDocument(file);
    } finally {
      reads--;
    }
  };

  // The title a program gives is its dialog's ("Print"), not the document's.
  const nameOf = (app: DBusValue | undefined) =>
    text(app) ? `Document from ${options.nameOf(text(app))}` : "Document";

  /** Prints or saves a document as the user said. `made`: for that choice, so
   *  that it has only the pages chosen. */
  async function carryOut(pdf: Uint8Array, name: string, answer: PrintAnswer, made: boolean) {
    const { choice, path } = answer;
    if (path !== null) await options.save(path, pdf);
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
              const answer = await options.ask(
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
              );
              if (!answer || closed.aborted) return [CANCELLED, NOTHING];
              const token = ++last;
              answers.set(token, { ...answer, app: text(app), name });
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
              const token = number(properties(given)["token"]);
              const known = answers.get(token);
              // Another program's answer is not this one's.
              const said = known?.app === text(app) ? known : null;
              if (said) answers.delete(token);
              const name = said?.name ?? nameOf(app);
              try {
                const pdf = await taken(message.files?.[number(index)]);
                const answer =
                  said ??
                  (await options.ask(
                    { id: text(handle), name, isMade: true },
                    { parent: text(parent), app: text(app) },
                    closed,
                  ));
                if (!answer || closed.aborted) return [CANCELLED, NOTHING];
                await carryOut(pdf, name, answer, said !== null);
                return [DONE, NOTHING];
              } catch (error) {
                console.warn("[portal] printing:", String(error));
                options.failed(name, error instanceof Error ? error.message : String(error));
                return [FAILED, NOTHING];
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
