// What Yore keeps of the user's printers: those they added, and what was
// chosen the last time with each. Every program of Yore's reads one file.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { KeptChoice } from "../../../printing.ts";
import type { PrinterFacts } from "./facts.ts";

/** A printer the user added, as it was when it last answered. */
export interface KeptPrinter extends Pick<
  PrinterFacts,
  "label" | "model" | "place" | "papers" | "loaded" | "printsColor" | "printsBothSides"
> {
  readonly id: string;
  /** What it calls itself on the network. */
  readonly service: string;
  /** Its number (HeardPrinter); not there where it said none. */
  readonly uuid?: string;
}

export interface Kept {
  readonly printers: readonly KeptPrinter[];
  /** By the printer; "" is the PDF. */
  readonly choices: Readonly<Record<string, Partial<KeptChoice>>>;
}

const SETTLE_MS = 100;
const NOTHING: Kept = { printers: [], choices: {} };
const isText = (value: unknown) => typeof value === "string";
type Held = Readonly<Record<string, unknown>>;
const isHeld = (value: unknown): value is Held => typeof value === "object" && value !== null;

function isPrinter(value: unknown): value is KeptPrinter {
  return (
    isHeld(value) &&
    ["id", "label", "model", "place", "service"].every((key) => isText(value[key])) &&
    (value["loaded"] === null || isText(value["loaded"])) &&
    (value["uuid"] === undefined || isText(value["uuid"])) &&
    typeof value["printsColor"] === "boolean" &&
    typeof value["printsBothSides"] === "boolean" &&
    Array.isArray(value["papers"]) &&
    value["papers"].every((each) => isHeld(each) && isText(each["id"]) && isText(each["label"]))
  );
}

function choiceOf(value: unknown): Partial<KeptChoice> {
  if (!isHeld(value)) return {};
  const { paper, twoSided, color } = value;
  return {
    ...(typeof paper === "string" && { paper }),
    ...((twoSided === "off" || twoSided === "long-edge" || twoSided === "short-edge") && {
      twoSided,
    }),
    ...(typeof color === "boolean" && { color }),
  };
}

/** What the file says; what is no printer or choice in it is left out. */
export function parseKept(text: string): Kept {
  const all: unknown = JSON.parse(text);
  if (!isHeld(all)) return NOTHING;
  return {
    printers: Array.isArray(all["printers"]) ? all["printers"].filter(isPrinter) : [],
    choices: isHeld(all["choices"])
      ? Object.fromEntries(
          Object.entries(all["choices"]).map(([key, value]) => [key, choiceOf(value)]),
        )
      : {},
  };
}

/** Replaces a file whole. */
export function replaceFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = join(dirname(path), `.${randomUUID()}`);
  try {
    writeFileSync(next, text, { mode: 0o600, flag: "wx" });
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

/** A file's text; "" where there is none. */
export function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  }
}

/** Hears a file change, or come; until the returned function runs. */
export function followFile(path: string, changed: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (name !== null && name !== basename(path)) return;
      timer ??= setTimeout(() => {
        timer = null;
        changed();
      }, SETTLE_MS);
    });
    watcher.on("error", (error) => {
      console.warn(`[printing] ${path} is not followed:`, String(error));
    });
    return () => {
      watcher.close();
      if (timer) clearTimeout(timer);
    };
  } catch (error) {
    console.warn(`[printing] ${path} is not followed:`, String(error));
    return () => {};
  }
}

export function openKept(path: string) {
  const now = () => parseKept(readText(path) || "{}");
  const read = (): Kept => {
    try {
      return now();
    } catch (error) {
      console.warn(`[printing] ${path} cannot be read:`, String(error));
      return NOTHING;
    }
  };
  return {
    read,
    /** Changes what is there now, whichever program wrote it. What cannot be
     *  read is not written over: this fails then. */
    change(how: (kept: Kept) => Kept): void {
      let held: Kept;
      try {
        held = now();
      } catch (error) {
        throw new Error(`The list of your printers (${path}) cannot be read.`, { cause: error });
      }
      replaceFile(path, `${JSON.stringify(how(held), null, 2)}\n`);
    },
  };
}
