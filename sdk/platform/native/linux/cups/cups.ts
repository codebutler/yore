// The computer's printers, as CUPS keeps them, and those the user added.
//
// One that was added is no queue of CUPS's: that would be the whole computer's
// and an administrator's to make. When something is printed on it CUPS is given
// its address, which anybody may do, and keeps a queue for as long as it needs
// one.
import { createHash } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { regionPaper } from "../../../papers.ts";
import type {
  FoundPrinter,
  KeptChoice,
  Printer,
  PrintingHost,
  PrintingState,
  PrintJob,
} from "../../../printing.ts";
import type { DBusConnection } from "../dbus/connection.ts";
import { hearPrinters, type HeardPrinter } from "./avahi.ts";
import {
  factsOf,
  JOB_FACTS,
  jobOf,
  PRINTER_FACTS,
  queueName,
  queueOf,
  type PrinterFacts,
} from "./facts.ts";
import {
  decodeAnswer,
  encodeRequest,
  numberOf,
  OPERATION,
  textOf,
  type IppAnswer,
  type IppAttribute,
  type IppRequest,
} from "./ipp.ts";
import { switchOnPrinting } from "./switch-on.ts";
import { followFile, readText, replaceFile } from "../kept-file.ts";
import { openKept, type KeptPrinter } from "./kept.ts";
import { defaultOf, withDefault } from "./lpoptions.ts";

const SOCKET = "/run/cups/cups.sock";
const NOTIFIER = "org.cups.cupsd.Notifier";
/** Every queue, to CUPS. */
const ALL = "ipp://localhost/";
const queueUri = (name: string) => `${ALL}printers/${encodeURIComponent(name)}`;

const LEASE_S = 600;
const ANSWER_MS = 30_000;
/** How long a printer on the network may take to say how it is. */
const PRINTER_MS = 5000;
/** The longest answer of a printer: they say some ten thousand bytes. */
const MOST_ANSWER = 1024 * 1024;
/** How often it is asked, while somebody looks at it. */
const AGAIN_MS = 5000;
/** One that is not heard of by then does not answer. */
const HEARD_MS = 4000;
const SETTLE_MS = 150;
/** How long CUPS may take to keep a document, and for each megabyte more. */
const TAKES_MS = 60_000;
const TAKES_MB_MS = 1000;
/** How long CUPS may take to learn what a printer can do. */
const QUEUE_MS = 30_000;

const NOT_THERE = 0x0406;
/** What a program can print without the maker's driver. */
const FORMATS = ["application/pdf", "image/urf", "image/pwg-raster"];

/** What a server says no with. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** An answer's bytes, up to a length. */
async function bytesOf(answer: Response, most: number): Promise<Uint8Array> {
  const reader = answer.body?.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) return Buffer.concat(parts);
    length += part.value.length;
    parts.push(part.value);
    if (length <= most) continue;
    reader?.cancel().catch(() => {});
    throw new Error("It says more than a printer has to say.");
  }
}

async function ask(
  where: { readonly socket: string } | { readonly uri: string },
  request: IppRequest,
  { user = "", timeout = ANSWER_MS }: { user?: string; timeout?: number } = {},
): Promise<IppAnswer> {
  const url = "uri" in where ? where.uri.replace(/^ipp/, "http") : "http://localhost/";
  // Bun's fetch also takes a socket's path, and how a server is trusted.
  const options: RequestInit & { unix?: string; tls: { rejectUnauthorized: boolean } } = {
    method: "POST",
    body: encodeRequest(request),
    headers: {
      "Content-Type": "application/ipp",
      // CUPS sees at its socket who asks: this only says that it may look.
      ...(user && { Authorization: `PeerCred ${user}` }),
    },
    // Whoever has a printer's name on the network does not send this computer
    // on to another address.
    ...("socket" in where ? { unix: where.socket } : { redirect: "error" }),
    // A printer vouches for itself: nobody else does. CUPS takes it so, too.
    tls: { rejectUnauthorized: false },
    signal: AbortSignal.timeout(timeout),
  };
  const answer = await fetch(url, options);
  const bytes = await bytesOf(answer, "uri" in where ? MOST_ANSWER : Infinity);
  if (!answer.ok)
    throw new Refused(
      answer.status,
      answer.status === 401 || answer.status === 403
        ? "You are not allowed to do this."
        : `It answered with an error (${String(answer.status)}).`,
    );
  const said = decodeAnswer(bytes);
  if (said.status >= 0x0400)
    throw new Refused(said.status, said.message || `It answered ${said.status.toString(16)}.`);
  return said;
}

const all = (names: readonly string[]): IppAttribute => [
  "keyword",
  "requested-attributes",
  ...names,
];
const isMissing = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  ["ENOENT", "ECONNREFUSED", "FailedToOpenSocket", "ConnectionRefused"].includes(
    String(error.code),
  );

export interface CupsOptions {
  readonly bus: () => Promise<DBusConnection>;
  readonly socket?: string;
  readonly home?: string;
  readonly config?: string;
  readonly locale?: string;
  /** Only the queues and what they print, and only while CUPS runs, which
   *  `runs` says as it changes: a desktop that waits for something to print
   *  must not start it. */
  readonly onlyWhile?: (runs: (on: boolean) => void) => () => void;
  /** How long a printer on the network may take to be heard of, in ms. */
  readonly heardWithin?: number;
  /** Told of a job that is over and was not printed. */
  readonly failed?: (job: PrintJob) => void;
}

export function openCups(options: CupsOptions): PrintingHost & { dispose(): void } {
  const {
    bus,
    socket = SOCKET,
    home = homedir(),
    locale = process.env["LC_ALL"] || process.env["LC_PAPER"] || process.env["LANG"] || "",
    onlyWhile,
    heardWithin = HEARD_MS,
  } = options;
  const config = options.config ?? process.env["XDG_CONFIG_HOME"] ?? join(home, ".config");
  const keptFile = join(config, "yore/printers.json");
  const optionsFile = join(home, ".cups/lpoptions");
  const kept = openKept(keptFile);
  const user = userInfo().username;
  const me: IppAttribute = ["name", "requesting-user-name", user];
  const cups = (request: IppRequest, timeout?: number) =>
    ask({ socket }, request, { user, ...(timeout !== undefined && { timeout }) });

  const listeners = new Set<() => void>();
  let state: PrintingState | null = null;
  /** What was last heard, and what those of it that count say. */
  let heard: readonly HeardPrinter[] = [];
  const answers = new Map<string, PrinterFacts>();
  let isLate = false;
  let looks = 0;
  let why: string | null = null;
  let stopAll: (() => void) | null = null;
  let isDisposed = false;

  interface Queue extends PrinterFacts {
    readonly id: string;
    readonly temporary: boolean;
    readonly device: string;
  }
  /** Null while CUPS is not there. */
  let queues: readonly Queue[] | null = null;
  /** It was asked, and is not there. */
  let isGone = false;
  let jobs: readonly PrintJob[] = [];
  let usual: string | null = null;

  /** Whether a printer that is heard is the one that was added. */
  const isIt = (mine: KeptPrinter, { name, uuid }: HeardPrinter) =>
    mine.service === name && (!mine.uuid || mine.uuid === uuid);
  /** What one that is found is kept as: its queue's name, unless that is
   *  another printer's too ("Study 2" and "Study.2"). */
  const idOf = ({ name, uuid }: Pick<HeardPrinter, "name" | "uuid">): string => {
    const id = queueName(name);
    const isShared =
      kept.read().printers.some((each) => each.id === id) ||
      heard.some((each) => each.name !== name && queueName(each.name) === id);
    if (!isShared) return id;
    const own = createHash("sha256").update(`${name}\n${uuid}`).digest("hex").slice(0, 8);
    return `${id.slice(0, 118)}_${own}`;
  };
  const build = (): PrintingState | null => {
    // (A desktop that only waits for it to print has nothing to say then.)
    const isOff = isGone && !onlyWhile;
    if (queues === null && !isOff) return null;
    const { printers: own } = kept.read();
    let options = "";
    try {
      options = readText(optionsFile);
    } catch (error) {
      console.warn("[printing] the default printer is not known:", String(error));
    }
    const queue = (id: string) => queues?.find((each) => each.id === id);
    const mine = own.map((each): Omit<Printer, "isDefault"> => {
      const { service, uuid: _uuid, ...printer } = each;
      /** On another network, or in this one's place. */
      const isAnother =
        heard.some(({ name }) => name === service) && !heard.some((found) => isIt(each, found));
      const now = answers.get(each.id);
      const held = queue(each.id);
      const isPrinting = held?.state === "printing";
      const isAway = isOff || (!now && (isLate || isAnother));
      return {
        ...printer,
        ...(now && {
          papers: now.papers.length ? now.papers : each.papers,
          loaded: now.loaded,
        }),
        isOwn: true,
        state: isPrinting ? "printing" : isAway ? "away" : (now?.state ?? "ready"),
        trouble:
          (isOff ? "Printing is switched off on this computer." : null) ??
          (isAnother
            ? "Another printer with its name is here. To print on that one, add it, too."
            : null) ??
          now?.trouble ??
          held?.trouble ??
          (isAway && !isPrinting ? "It does not answer. It may be switched off." : null),
      };
    });
    const others = (queues ?? [])
      .filter((each) => !each.temporary && !own.some(({ id }) => id === each.id))
      .map(
        ({ temporary: _temporary, device: _device, ...each }): Omit<Printer, "isDefault"> => ({
          ...each,
          isOwn: false,
        }),
      );
    const everything = [...mine, ...others].sort((a, b) => a.label.localeCompare(b.label));
    const wanted = [defaultOf(options), usual, everything.length === 1 ? everything[0]?.id : null];
    const chosen = wanted.find((id) => everything.some((each) => each.id === id));
    /** One of the network's that the computer has as a queue already. */
    const isQueue = ({ name }: HeardPrinter) =>
      queues?.some(({ temporary, device, id }) => {
        if (temporary) return false;
        let at = device;
        try {
          at = decodeURIComponent(device);
        } catch {
          // Its address has a "%" of its own.
        }
        return id === queueName(name) || at.includes(`//${name}._ipp`);
      }) ?? false;
    return {
      printers: everything.map((each) => ({ ...each, isDefault: each.id === chosen })),
      found: looks
        ? heard
            .filter((each) => !own.some((mine) => isIt(mine, each)) && !isQueue(each))
            .map(
              ({ says, ...each }): FoundPrinter => ({
                id: idOf(each),
                label: each.name,
                model: says.get("ty") ?? "",
                place: says.get("note") ?? "",
                works: (says.get("pdl") ?? "")
                  .toLowerCase()
                  .split(",")
                  .some((each) => FORMATS.includes(each.trim())),
              }),
            )
            .sort((a, b) => a.label.localeCompare(b.label))
        : [],
      jobs,
      why,
      isOff: isOff || why !== null,
    };
  };
  let said = "null";
  const tell = () => {
    const next = build();
    const text = JSON.stringify(next);
    if (text === said || isDisposed) return;
    said = text;
    state = next;
    for (const listener of listeners) listener();
  };

  // What CUPS says.
  /** The jobs that were there, to tell how one ended. */
  const watched = new Map<number, PrintJob>();
  const ended = async (job: PrintJob) => {
    const {
      jobs: [now],
    } = await cups({
      operation: OPERATION.getJobAttributes,
      about: [["uri", "job-uri", `${ALL}jobs/${String(job.id)}`], me, all(["job-state"])],
    });
    const ABORTED = 8;
    if (now && numberOf(now, "job-state") === ABORTED) options.failed?.(job);
  };
  /** A computer with no queue at all is told that there is none. */
  const none = (error: unknown) => {
    if (error instanceof Refused && error.status === NOT_THERE) return null;
    throw error;
  };
  const read = async () => {
    try {
      const [printers, printing, first] = await Promise.all([
        cups({ operation: OPERATION.getPrinters, about: [me, all(PRINTER_FACTS)] }).catch(none),
        cups({
          operation: OPERATION.getJobs,
          about: [
            ["uri", "printer-uri", ALL],
            me,
            ["boolean", "my-jobs", true],
            ["keyword", "which-jobs", "not-completed"],
            all(JOB_FACTS),
          ],
        }),
        cups({ operation: OPERATION.getDefault, about: [all(["printer-name"])] }).catch(none),
      ]);
      isGone = false;
      queues = (printers?.printers ?? [])
        .filter((each) => textOf(each, "printer-name"))
        .map((each) => {
          const id = textOf(each, "printer-name");
          return {
            id,
            ...factsOf(each, id),
            temporary: each.get("printer-is-temporary")?.[0] === true,
            device: textOf(each, "device-uri"),
          };
        });
      usual = first?.printers[0] ? textOf(first.printers[0], "printer-name") : null;
      const labels = new Map(kept.read().printers.map(({ id, label }) => [id, label]));
      jobs = printing.jobs.flatMap((each) => {
        const name = queueOf(textOf(each, "job-printer-uri"));
        const queue = queues?.find(({ id }) => id === name);
        const label = labels.get(name) ?? queue?.label ?? name;
        return jobOf(each, { label, trouble: queue?.trouble ?? null }) ?? [];
      });
      for (const [id, job] of watched)
        if (!jobs.some((each) => each.id === id)) {
          watched.delete(id);
          if (options.failed) ended(job).catch(() => {});
          // Its printer may be free now.
          void askPrinters();
        }
      for (const job of jobs) watched.set(job.id, job);
    } catch (error) {
      if (!isMissing(error)) console.warn("[printing] CUPS does not answer:", String(error));
      if (isMissing(error)) {
        queues = null;
        isGone = true;
      }
      jobs = [];
    }
    tell();
  };
  let reading: Promise<void> | null = null;
  let isStale = false;
  const readAgain = (): Promise<void> => {
    if (reading) {
      isStale = true;
      return reading;
    }
    reading = (async () => {
      do {
        isStale = false;
        await read();
      } while (isStale as boolean);
    })().finally(() => {
      reading = null;
    });
    return reading;
  };

  /** Asks the user's own printers how they are. */
  const askPrinters = async () => {
    const own = kept.read().printers;
    for (const id of answers.keys()) if (!own.some((each) => each.id === id)) answers.delete(id);
    await Promise.all(
      own.map(async (each) => {
        const uri = heard.find((found) => isIt(each, found))?.uri;
        if (!uri) {
          answers.delete(each.id);
          return;
        }
        try {
          answers.set(each.id, await factsAt(uri, each.service));
        } catch {
          answers.delete(each.id);
        }
      }),
    );
    tell();
  };

  /** Follows CUPS's own news until the returned function runs. */
  const followNews = (): ((ended?: boolean) => void) => {
    let isOver = false;
    let hasEnded = false;
    let id: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopSignals = () => {};
    const about = (subscription: number): readonly IppAttribute[] => [
      ["uri", "printer-uri", ALL],
      ["integer", "notify-subscription-id", subscription],
      me,
    ];
    const subscribe = async () => {
      const made = await cups({
        operation: OPERATION.createPrinterSubscriptions,
        about: [["uri", "printer-uri", ALL], me],
        subscription: [
          ["uri", "notify-recipient-uri", "dbus://"],
          [
            "keyword",
            "notify-events",
            "job-created",
            "job-completed",
            "job-stopped",
            "job-state-changed",
            "job-progress",
            "printer-added",
            "printer-deleted",
            "printer-state-changed",
          ],
          ["integer", "notify-lease-duration", LEASE_S],
        ],
      });
      id = made.subscriptions[0] ? numberOf(made.subscriptions[0], "notify-subscription-id") : null;
      if (isOver && !hasEnded) cancel();
    };
    const cancel = () => {
      if (id === null) return;
      cups({ operation: OPERATION.cancelSubscription, about: about(id) }).catch(() => {});
      id = null;
    };
    const renew = setInterval(
      () => {
        if (id === null) return;
        cups({
          operation: OPERATION.renewSubscription,
          about: about(id),
          subscription: [["integer", "notify-lease-duration", LEASE_S]],
        }).catch((error: unknown) => {
          // CUPS was started anew and knows nothing of it.
          if (error instanceof Refused && error.status === NOT_THERE) return subscribe();
          return undefined;
        });
      },
      (LEASE_S / 2) * 1000,
    );
    // The program CUPS tells its news with can fail: what prints is not shown
    // for ever because the last word was lost.
    const look = setInterval(() => {
      if (jobs.length) void readAgain();
    }, AGAIN_MS);
    bus()
      .then(async (made) => {
        if (isOver) return;
        stopSignals = made.subscribe({ interface: NOTIFIER }, () => {
          timer ??= setTimeout(() => {
            timer = null;
            void readAgain();
          }, SETTLE_MS);
        });
        await subscribe();
        // Something may have changed before it was told of.
        await readAgain();
      })
      .catch((error: unknown) => {
        if (!isMissing(error))
          console.warn("[printing] what CUPS prints is not followed:", String(error));
      });
    // A CUPS that ended is told nothing: any request starts it again.
    return (ended = false) => {
      isOver = true;
      hasEnded = ended;
      clearInterval(renew);
      clearInterval(look);
      if (timer) clearTimeout(timer);
      stopSignals();
      if (!ended) cancel();
    };
  };

  /** Hears of printers while somebody looks for them, or has some. (One that
   *  only waits for something to print asks nobody how they are.) */
  let stopHearing: (() => void) | null = null;
  const hear = () => {
    const isWanted =
      !onlyWhile && stopAll !== null && (looks > 0 || kept.read().printers.length > 0);
    if (!isWanted) {
      stopHearing?.();
      stopHearing = null;
      return;
    }
    if (stopHearing) return;
    let stop = () => {};
    let isOver = false;
    isLate = false;
    const late = setTimeout(() => {
      isLate = true;
      tell();
    }, heardWithin);
    const failed = (error: unknown) => {
      if (isOver) return;
      why = error instanceof Error ? error.message : String(error);
      tell();
    };
    bus().then((made) => {
      if (isOver) return;
      stop = hearPrinters(
        made,
        (printers) => {
          heard = printers;
          why = null;
          tell();
          void askPrinters();
        },
        failed,
      );
    }, failed);
    const again = setInterval(() => void askPrinters(), AGAIN_MS);
    stopHearing = () => {
      isOver = true;
      clearTimeout(late);
      clearInterval(again);
      stop();
      heard = [];
      answers.clear();
    };
  };

  const start = () => {
    if (onlyWhile) {
      let stop: ReturnType<typeof followNews> | null = null;
      const quit = onlyWhile((runs) => {
        if (runs === (stop !== null)) return;
        stop?.(true);
        stop = runs ? followNews() : null;
        if (runs) return;
        queues = null;
        jobs = [];
        watched.clear();
        tell();
      });
      return () => {
        quit();
        stop?.();
      };
    }
    void readAgain();
    const stops = [
      followNews(),
      followFile(optionsFile, tell),
      followFile(keptFile, () => {
        hear();
        tell();
        void askPrinters();
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  };

  /** Changes what is kept, and shows it at once. */
  const keep = (how: Parameters<typeof kept.change>[0]) => {
    kept.change(how);
    hear();
    tell();
  };
  const setDefault = (id: string | null) => {
    replaceFile(optionsFile, withDefault(readText(optionsFile), id));
    tell();
  };

  /** Where a printer is now; null when it is not heard of within a time. It is
   *  listened for here when nobody follows the printers. */
  const addressOf = (mine: KeptPrinter): Promise<string | null> => {
    const among = (printers: readonly HeardPrinter[]) =>
      printers.find((each) => isIt(mine, each))?.uri ?? null;
    const known = among(heard);
    if (known !== null) return Promise.resolve(known);
    return new Promise((resolve) => {
      let isOver = false;
      let stop = () => {};
      const end = (uri: string | null) => {
        isOver = true;
        clearTimeout(late);
        stop();
        resolve(uri);
      };
      const late = setTimeout(end, heardWithin, null);
      bus().then(
        (made) => {
          if (isOver) return;
          stop = hearPrinters(
            made,
            (printers) => {
              const uri = among(printers);
              if (uri !== null) end(uri);
            },
            () => {},
          );
        },
        () => {
          end(null);
        },
      );
    });
  };

  /** CUPS's own queue for a printer, made if there is none: its address. */
  const queueFor = async (printer: KeptPrinter): Promise<string> => {
    const uri = await addressOf(printer);
    if (!uri) throw new Error(`${printer.label} does not answer. It may be switched off.`);
    const {
      printers: [made],
    } = await cups({
      operation: OPERATION.createLocalPrinter,
      about: [["uri", "printer-uri", ALL], me],
      printer: [
        ["name", "printer-name", printer.id],
        ["uri", "device-uri", uri],
        ["text", "printer-info", printer.label],
        ["text", "printer-location", printer.place],
      ],
    });
    const queue = (made && textOf(made, "printer-uri-supported")) || queueUri(printer.id);
    // It is stopped until CUPS has asked the printer what it can do.
    for (const until = Date.now() + QUEUE_MS; ; await new Promise((r) => setTimeout(r, 250))) {
      const {
        printers: [now],
      } = await cups({
        operation: OPERATION.getPrinterAttributes,
        about: [["uri", "printer-uri", queue], me, all(PRINTER_FACTS)],
      });
      if (now && factsOf(now, printer.id).state !== "stopped") return queue;
      if (Date.now() > until) throw new Error(`${printer.label} did not say what it can do.`);
    }
  };

  return {
    regionPaper: regionPaper(locale),
    read: () => state,
    subscribe(listener) {
      if (isDisposed) return () => {};
      const mine = () => {
        listener();
      };
      listeners.add(mine);
      if (!stopAll) {
        stopAll = start();
        hear();
      }
      return () => {
        listeners.delete(mine);
        if (listeners.size) return;
        stopAll?.();
        stopAll = null;
        hear();
        // What is no longer followed is not known.
        state = null;
        said = "null";
      };
    },
    look() {
      looks++;
      hear();
      tell();
      let isOver = false;
      return () => {
        if (isOver) return;
        isOver = true;
        looks--;
        hear();
        tell();
      };
    },
    async switchOn() {
      await switchOnPrinting(await bus());
      why = null;
      stopHearing?.();
      stopHearing = null;
      hear();
      await readAgain();
    },
    async add(id) {
      const mine = kept.read().printers;
      const printer = heard.find(
        (each) => !mine.some((own) => isIt(own, each)) && idOf(each) === id,
      );
      if (!printer) throw new Error("It is no longer there.");
      const facts = await factsAt(printer.uri, printer.name).catch((error: unknown) => {
        throw new Error("It does not answer.", { cause: error });
      });
      const { label: _label, state: _state, trouble: _trouble, ...can } = facts;
      const { name: service, uuid } = printer;
      const added: KeptPrinter = { ...can, id, label: service, service, ...(uuid && { uuid }) };
      answers.set(id, facts);
      keep((now) => ({
        ...now,
        printers: [...now.printers.filter((each) => each.id !== id), added],
      }));
    },
    remove(id) {
      keep(({ printers, choices: { [id]: _gone, ...choices } }) => ({
        printers: printers.filter((each) => each.id !== id),
        choices,
      }));
      if (defaultOf(readText(optionsFile)) === id) setDefault(null);
      return Promise.resolve();
    },
    setDefault(id) {
      setDefault(id);
      return Promise.resolve();
    },
    lastChoice: (id) => kept.read().choices[id ?? ""] ?? {},
    async print(document, title, choice, { fits = false } = {}) {
      const { printer: id, copies, pages, paper, twoSided, color } = choice;
      const last: KeptChoice = { paper, twoSided, color };
      const remember = () => {
        try {
          kept.change((now) => ({ ...now, choices: { ...now.choices, [id ?? ""]: last } }));
        } catch (error) {
          // It is printed all the same.
          console.warn("[printing] the choice is not kept:", String(error));
        }
      };
      if (id === null) {
        remember();
        return;
      }
      const own = kept.read().printers.find((each) => each.id === id);
      const uri = own ? await queueFor(own) : queueUri(id);
      await cups(
        {
          operation: OPERATION.printJob,
          about: [
            ["uri", "printer-uri", uri],
            me,
            ["name", "job-name", title],
            ["mimeType", "document-format", "application/pdf"],
          ],
          job: [
            ["integer", "copies", copies],
            ["keyword", "media", paper],
            ["keyword", "sides", twoSided === "off" ? "one-sided" : `two-sided-${twoSided}`],
            ["keyword", "print-color-mode", color ? "color" : "monochrome"],
            // A document made for the paper has margins of its own.
            ["keyword", "print-scaling", fits ? "auto-fit" : "none"],
            ...(pages
              ? [
                  [
                    "range",
                    "page-ranges",
                    ...pages.map(({ first, last: end }) => [first, end] as const),
                  ] as const,
                ]
              : []),
          ],
          document,
        },
        TAKES_MS + (document.length / 1e6) * TAKES_MB_MS,
      ).catch((error: unknown) => {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        const label = own?.label ?? queues?.find((each) => each.id === id)?.label ?? id;
        throw new Error(`CUPS did not take the document for ${label} in time.`, { cause: error });
      });
      remember();
      if (stopAll) await readAgain();
    },
    async cancel(job) {
      await cups({
        operation: OPERATION.cancelJob,
        about: [["uri", "job-uri", `${ALL}jobs/${String(job)}`], me],
      });
      watched.delete(job);
      if (stopAll) await readAgain();
    },
    dispose() {
      isDisposed = true;
      listeners.clear();
      stopAll?.();
      stopAll = null;
      hear();
    },
  };
}

/** What the printer at `uri` says of itself now. */
async function factsAt(uri: string, name: string): Promise<PrinterFacts> {
  const {
    printers: [said],
  } = await ask(
    { uri },
    {
      operation: OPERATION.getPrinterAttributes,
      about: [["uri", "printer-uri", uri], all(PRINTER_FACTS)],
    },
    { timeout: PRINTER_MS },
  );
  if (!said) throw new Error("It said nothing of itself.");
  return factsOf(said, name);
}
