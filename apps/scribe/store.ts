// store.ts — Scribe's pure, headless-importable logic: the Dictionary panel's
// data model (built from sdk/system/scripting/dictionary.js — no DOM) and small pure
// helpers (path labels, split-ratio clamping). The VM/REPL/save lifecycle and
// window mounting stay in index.ts, which owns real I/O and the toolkit's
// DOM-free window seams — this module is the part that's cheap to unit-test.

import { listDictionaries, verbSnippet, eventSnippet } from "../../sdk/system/scripting/dictionary.ts";

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.85;
export const SPLIT_DEFAULT = 0.6;
export const DICT_MIN_PX = 200;
export const DICT_DEFAULT_PX = 320;

export function clampSplit(r: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Scribe";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Scribe";
}

// ── App registry shapes this module reads (the scripting-dictionary field of
// sdk/system/apps.js's APPS map — see sdk/system/scripting/dictionary.js's own header
// comment for the full contract) ────────────────────────────────────────

interface TypeSpec {
  readonly type?: string;
  readonly optional?: boolean;
}
interface VerbDecl {
  readonly description?: string;
  readonly args?: Record<string, TypeSpec | string>;
}
interface EventDecl {
  readonly description?: string;
  readonly topic?: string;
  readonly payload?: Record<string, TypeSpec | string>;
}
export interface AppRegistryEntry {
  readonly label?: string;
  readonly icon?: string;
  readonly verbs?: Record<string, VerbDecl>;
  readonly events?: Record<string, EventDecl>;
}
export type AppsRegistry = Record<string, AppRegistryEntry>;

interface NormalizedVerb {
  readonly description: string;
  readonly args: Record<string, TypeSpec>;
}
interface NormalizedEvent {
  readonly description: string;
  readonly topic: string;
  readonly payload: Record<string, TypeSpec>;
}
interface DictionaryEntry {
  readonly appId: string;
  readonly label: string;
  readonly className: string;
  readonly icon: string | null;
  readonly description: string | null;
  readonly verbs: Record<string, NormalizedVerb>;
  readonly events: Record<string, NormalizedEvent>;
}

// ── Dictionary panel data model ─────────────────────────────────────────

export interface Snippet {
  readonly text: string;
  readonly cursorOffset: number | null;
}

export type DictItem =
  | { readonly kind: "subhead"; readonly text: string }
  | { readonly kind: "grouphead"; readonly text: string }
  | {
      readonly kind: "row";
      readonly sig: string;
      readonly desc: string;
      readonly snippet: Snippet;
    };

export interface DictGroup {
  readonly id: string;
  readonly label: string;
  readonly idLabel: string | null;
  readonly icon: string; // bare px- suffix, e.g. "bookmark" (Icon prepends "px-")
  readonly defaultOpen: boolean;
  readonly items: readonly DictItem[];
}

const STANDARD_VERBS_DOC: readonly { verb: string; description: string }[] = [
  { verb: "launch", description: "Launch the app (start a visual; show a windowed app)." },
  { verb: "activate", description: "Launch and bring a window to the front." },
  { verb: "quit", description: "Graceful quit — runs close prompts." },
  { verb: "kill", description: "Forceful quit — no prompts, no cancel." },
  { verb: "show", description: "Show the app's window (windowed apps only)." },
  { verb: "hide", description: "Hide the app's window (windowed apps only)." },
  { verb: "isVisible", description: "Bool — is the app visible right now?" },
  { verb: "isRunning", description: "Bool — does the app have a live process record?" },
  { verb: "windows", description: "List of window snapshots." },
  { verb: "windowCount", description: "Number of open windows." },
];

function folderActionSnippet(): Snippet {
  const text = [
    `FolderAction.watch("/Home/Inbox", {`,
    `  "onAdd": Fn.new {|e|`,
    `    System.print("added: %(e["path"])")`,
    `  },`,
    `})`,
  ].join("\n");
  const pathStart = text.indexOf('"/Home/Inbox"');
  return { text, cursorOffset: pathStart >= 0 ? pathStart + 1 : null };
}

function renderVerbSignature(className: string, verb: string, decl: NormalizedVerb): string {
  const argList = Object.entries(decl.args)
    .map(([name, spec]) => (spec.optional ? `${name}?` : name))
    .join(", ");
  return `${className}.${verb}(${argList ? "{" + argList + "}" : ""})`;
}

function standardSuiteGroup(): DictGroup {
  const items: DictItem[] = [
    { kind: "subhead", text: "Available on every app via App.<verb>(id):" },
    ...STANDARD_VERBS_DOC.map(
      ({ verb, description }): DictItem => ({
        kind: "row",
        sig: `App.${verb}(id)`,
        desc: description,
        snippet: { text: `App.${verb}("")`, cursorOffset: `App.${verb}("`.length },
      }),
    ),
    { kind: "grouphead", text: "Folder Actions" },
    {
      kind: "row",
      sig: "FolderAction.watch(path, handlers)",
      desc: "Run handlers when items are added / removed / changed under a folder. Returns a handle; .stop() unsubscribes.",
      snippet: folderActionSnippet(),
    },
  ];
  return {
    id: "__standard__",
    label: "Standard Suite",
    idLabel: null,
    icon: "bookmark",
    defaultOpen: true,
    items,
  };
}

/** Build the app-owned dictionary groups (Mail, Buddies, …) — every app that
 *  declares a scriptable surface via its registry `verbs`/`events`. */
export function buildDictionaryGroups(apps: AppsRegistry): DictGroup[] {
  const dictionaries = listDictionaries(apps) as DictionaryEntry[];

  return dictionaries.map((app): DictGroup => {
    const items: DictItem[] = [];
    if (app.description) items.push({ kind: "subhead", text: app.description });

    const verbEntries = Object.entries(app.verbs);
    if (verbEntries.length > 0) {
      items.push({ kind: "grouphead", text: "Verbs" });
      for (const [verb, decl] of verbEntries) {
        items.push({
          kind: "row",
          sig: renderVerbSignature(app.className, verb, decl),
          desc: decl.description,
          snippet: verbSnippet(app.className, verb, decl),
        });
      }
    }

    const eventEntries = Object.entries(app.events);
    if (eventEntries.length > 0) {
      items.push({ kind: "grouphead", text: "Events" });
      for (const [, decl] of eventEntries) {
        items.push({
          kind: "row",
          sig: `Bus.on("${decl.topic}")`,
          desc: decl.description,
          snippet: eventSnippet(decl.topic, decl),
        });
      }
    }

    return {
      id: app.appId,
      label: app.label,
      idLabel: app.appId,
      icon: (app.icon || "px-app").replace(/^px-/, ""),
      defaultOpen: false,
      items,
    };
  });
}

/** The full Dictionary panel model: Standard Suite (always first, always
 *  open) followed by every app's group, alphabetically (listDictionaries
 *  already sorts). */
export function buildDictionaryTree(apps: AppsRegistry): DictGroup[] {
  return [standardSuiteGroup(), ...buildDictionaryGroups(apps)];
}
