// Per-app permission gate for script-mediated app control (issue #66).
// Modeled on macOS Automation prompts: the first time a script targets an
// app with a CONTROL verb (launch/quit/tell/…; read-only queries stay
// ungated), the user is asked "Allow scripts to control <App>?" with
// Always / Once / Never. Always/Never persist per-app in identity prefs
// (PERMISSIONS_PREF_KEY); Once lasts for the lifetime of the gate instance
// (one gate per Wren VM, so "this script run"). Dismissing the prompt
// (Esc / titlebar ×) denies without persisting anything.
//
// Enforced in ONE place: createAppDispatcher's `checkPermission` hook
// (sdk/wren/app-dispatch.js), wired ONLY by the Wren stdlib glue — in-realm
// direct callers (Cards → Mail.openCompose) and Butler's tell_app tool
// don't pass the hook and stay ungated.
//
// This module is deliberately dependency-light (no identity.js / dialog.js
// static imports) so it loads headless under `bun test`. The wired
// factory (createScriptPermissionGate) pulls those in via dynamic import
// at call time.

import { YoreError } from "../../../std/errors.ts";
import { quotedName, shownName } from "../../../std/shown-name.ts";
import type { DialogParent } from "../../dialog.ts";
import { forDesktop } from "../../program/internal/calling.ts";
import { cameWithYore, programSpec, type Program } from "../../program/internal/program.ts";

export const PERMISSIONS_PREF_KEY = "scriptAppPermissions";

export class PermissionError extends YoreError<"PERMISSION_DENIED"> {
  constructor(message: string) {
    super(message, "PERMISSION_DENIED");
  }
}

/** Persisted per-app decisions ("always" | "never"). */
type PermissionsMap = Record<string, string | undefined>;

/**
 * Build a gate from injected persistence + prompt deps (tests pass stubs).
 *
 *   load() → { [appId]: "always" | "never" } | undefined
 *   save(map) → persists the whole map
 *   ask(appId, label) → "always" | "once" | "never" | anything-else=dismiss
 *
 * Returns { check(appId, verb, label) } — resolves when allowed, throws
 * PermissionError when denied. Concurrent checks for the same app share
 * one prompt.
 */
export function createPermissionGate({
  load,
  save,
  ask,
  denied = (appId, verb) => `scripts are not allowed to control ${appId} ("${verb}" denied)`,
}: {
  load(this: void): PermissionsMap | undefined | Promise<PermissionsMap | undefined>;
  save(this: void, map: PermissionsMap): unknown;
  ask(this: void, appId: string, label: unknown, path?: string): unknown;
  /** The refusal's message (default: the app-control wording). */
  denied?: (key: string, verb: string) => string;
}) {
  const onceGrants = new Set<string>(); // appIds granted "Once" for this gate's lifetime
  const pending = new Map<string, Promise<unknown>>(); // appId → in-flight ask() promise

  async function persist(appId: string, value: string) {
    const cur: PermissionsMap = (await load()) || {};
    await save({ ...cur, [appId]: value });
  }

  /** `path`: the file the question is about, when it names one. */
  async function check(appId: string, verb: string, label: unknown = appId, path?: string) {
    const map: PermissionsMap = (await load()) || {};
    const saved = map[appId];
    if (saved === "always") return;
    if (saved === "never") throw new PermissionError(denied(appId, verb));
    if (onceGrants.has(appId)) return;

    let prompt = pending.get(appId);
    if (!prompt) {
      prompt = Promise.resolve(ask(appId, label, path)).finally(() => pending.delete(appId));
      pending.set(appId, prompt);
    }
    const answer = await prompt;
    if (answer === "always") {
      await persist(appId, "always");
      return;
    }
    if (answer === "once") {
      onceGrants.add(appId);
      return;
    }
    if (answer === "never") await persist(appId, "never");
    // "never" and dismissal both deny this call; only "never" persists.
    throw new PermissionError(denied(appId, verb));
  }

  /** Whether `appId` is allowed now, without asking: a saved Always, or a
   *  Once this gate gave. (A subscription granted earlier stops delivering
   *  once this turns false: the user chose Never since.) */
  async function allowed(appId: string): Promise<boolean> {
    const saved = ((await load()) || {})[appId];
    if (saved === "always") return true;
    if (saved === "never") return false;
    return onceGrants.has(appId);
  }

  return { check, allowed };
}

/** The saved decisions, from identity prefs (one map for every kind). In an
 *  app worker the main thread owns them: the worker realm has no identity
 *  store, so they are read and written through the permissions transport. */
async function loadSaved(): Promise<PermissionsMap | undefined> {
  if (permissionsTransport) {
    const map: PermissionsMap = {};
    for (const { appId, value } of await permissionsTransport.loadPermissions()) map[appId] = value;
    return map;
  }
  const identity = await import("../../identity/internal/keys.ts");
  // The prefs store's declared value type predates object-valued prefs.
  return (await identity.loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] as unknown as
    | PermissionsMap
    | undefined;
}

async function saveSaved(map: PermissionsMap): Promise<void> {
  if (permissionsTransport) {
    const transport = permissionsTransport;
    const current = (await loadSaved()) ?? {};
    for (const [key, value] of Object.entries(map)) {
      if (current[key] === value || (value !== "always" && value !== "never")) continue;
      await transport.setPermission(key, value);
    }
    return;
  }
  const identity = await import("../../identity/internal/keys.ts");
  await identity.setPref(
    PERMISSIONS_PREF_KEY,
    // setPref's value type predates object-valued prefs; the pref store
    // persists any JSON-able value at runtime.
    map as unknown as Parameters<typeof identity.setPref>[1],
  );
}

/** What a permission question may add to its one sentence. */
interface QuestionDetail {
  /** The program has no file to remember it by: Allow / Don't Allow, for its run. */
  readonly transient?: boolean;
  /** The file it is about, on a line of its own. */
  readonly path?: string | undefined;
  /** What a yes comes to, where the sentence alone does not say it. */
  readonly about?: string | undefined;
  /** The window it is a sheet on: where the user did what it is about. */
  readonly parent?: DialogParent | undefined;
}

/**
 * The one permission question: Always / Never / Once. A sheet on `parent`, so
 * nothing gets between the two; screen modal without one. No button
 * is the default, so an Enter typed as it appears answers nothing; Escape and
 * the close box mean "not now" (refused this time, nothing remembered).
 */
export async function askPermission(
  title: string,
  lead: string,
  subject: string,
  tail: string,
  { transient = false, path, about, parent }: QuestionDetail = {},
): Promise<unknown> {
  return forDesktop(() =>
    showQuestion(title, lead, subject, tail, { transient, path, about, parent }),
  );
}

/** The question itself. The program that waits for the answer has no part in
 *  what the dialog reads and shows. */
async function showQuestion(
  title: string,
  lead: string,
  subject: string,
  tail: string,
  { transient, path, about, parent = null }: QuestionDetail,
): Promise<unknown> {
  const { openDialog } = await import("../../dialog/internal/open-dialog.ts");
  const { Box, Text: TextLabel, run } = await import("../../../gui/toolkit.ts");
  // A name is whatever the file is called: it cannot end the quotation, nor the
  // line.
  const name = quotedName(subject) || "a program";
  const body = new Box().child(new TextLabel(lead, run(name).bold(), tail));
  if (path) body.child(new TextLabel(shownName(path, 1024)).wordBreak("break-word"));
  if (about) body.child(new TextLabel(about));
  body.child(
    new TextLabel()
      .text(
        transient
          ? "It has no file yet, so the answer lasts until it ends."
          : "“Always” and “Never” are remembered — change them later in Security settings.",
      )
      .dialogNote(),
  );
  if (transient)
    return await openDialog({
      mode: "custom",
      title,
      body,
      parent,
      cancel: false,
      grants: true,
      defaultButton: "none",
      okLabel: "Allow",
      // The program chose the moment, not the user (in-front.ts).
      agree: ["Allow"],
      extraButtons: [{ label: "Don’t Allow", value: "deny" }],
    }).then((v) => (v === true ? "once" : "deny"));
  // Screen modal with no parent: a permission is a system-level grant, and
  // the program may be running with no window of its own at all. Esc / ×
  // resolve false → fall through to dismissal (deny once).
  return await openDialog({
    mode: "custom",
    title,
    body,
    parent,
    cancel: false,
    grants: true,
    defaultButton: "none",
    okLabel: "Always",
    agree: ["Always", "Once"],
    extraButtons: [
      { label: "Never", value: "never" },
      { label: "Once", value: "once" },
    ],
  }).then((v) => (v === true ? "always" : v));
}

/**
 * The wired gate the Wren stdlib uses: persistence in identity prefs,
 * prompt via the system dialog. One instance per VM so "Once" scopes to
 * a single script run.
 */
export function createScriptPermissionGate() {
  return createPermissionGate({
    load: loadSaved,
    save: saveSaved,
    ask: (_appId: string, label: unknown) =>
      askPermission("Script Permission", "Allow scripts to control ", String(label), "?"),
  });
}

/** The saved-decision key for a program doing `action` as the user:
 *  `<action>:<folder>/<title>`, like `signingKey` (`mail:`, `nostr:`). */
export function programActionKey(action: string, program: { title: string; path: string }): string {
  return `${action}:${program.path && program.title ? `${program.path}/${program.title}` : program.path || program.title}`;
}

/**
 * Every way a program may act as the user, and how it is asked: the dialog's
 * title and the end of "Allow <program> to …?". The Security panel words its
 * rows from the same table, and Wren's `Security.grants` names them by key.
 */
export const PROGRAM_ACTIONS = {
  sign: { title: "Sign as You", doing: "sign messages as you" },
  mail: { title: "Send Mail as You", doing: "send mail as you" },
  nostr: { title: "Post to Nostr as You", doing: "post to Nostr as you" },
  "nostr-account": {
    title: "Change Your Nostr Account",
    doing: "change your Nostr profile, follows and lists, and delete your notes and media",
  },
  "nostr-dms": { title: "Read Your Direct Messages", doing: "read your Nostr direct messages" },
  "nostr-settings": {
    title: "Change Nostr Settings",
    doing: "change the relays and media servers your Nostr account uses",
  },
  chat: { title: "Chat as You", doing: "chat in rooms as you" },
  news: { title: "Read and Post News as You", doing: "read your YoreNews feeds and post to yours" },
  calendar: {
    title: "Use Your Calendar",
    doing: "read and change your calendar and send invitations as you",
  },
  yorelink: { title: "Share as You", doing: "share live sessions as you" },
  "local-network": {
    title: "Reach Your Local Network",
    doing: "connect to programs on this computer and devices on your network",
  },
  network: {
    title: "Change Network Settings",
    doing: "change your network settings and what this desktop shares",
  },
  sync: {
    title: "Pair Folders",
    doing: "sync your folders with other desktops, and read their invites",
  },
  internet: { title: "Use the Network", doing: "use the network" },
  control: {
    title: "Use Your Desktop",
    doing: "use your mouse and keyboard, and see the screen when it asked to",
  },
  packages: {
    title: "Install Programs",
    doing: "install and remove packages (large downloads and their data)",
  },
  "hidden-files": {
    title: "Open Hidden Files",
    doing: "open the hidden files in your home folder",
    about: "Such files start programs when you log in, and hold passwords and keys.",
  },
} as const satisfies Readonly<
  Record<string, { readonly title: string; readonly doing: string; readonly about?: string }>
>;

/** A way a program may act as the user (a `PROGRAM_ACTIONS` key). */
export type ProgramAction = keyof typeof PROGRAM_ACTIONS;

/** Whether `action` is one of `PROGRAM_ACTIONS`. */
export function isProgramAction(action: string): action is ProgramAction {
  return Object.hasOwn(PROGRAM_ACTIONS, action);
}

/**
 * A gate a program passes to act as the user in one way: the same saved
 * decisions, keyed by `programActionKey`. One instance per program, so
 * "Once" lasts its run. A `transient` gate (a program with no file, so no
 * stable name to remember an answer by) never saves one: it asks each run.
 */
function createProgramActionGate(action: ProgramAction, transient: boolean) {
  const { title, doing, about }: { title: string; doing: string; about?: string } =
    PROGRAM_ACTIONS[action];
  return createPermissionGate({
    load: transient ? () => ({}) : loadSaved,
    save: transient ? () => {} : saveSaved,
    ask: (_key: string, label: unknown, path?: string) =>
      askPermission(title, "Allow ", String(label), ` to ${doing}?`, { transient, path, about }),
    denied: (key) =>
      `${key.slice(action.length + 1).replace(/^[0-9a-f]{64}\//, "")} is not allowed to ${doing} ("${action}" denied)`,
  });
}

const actionGates = new Map<string, WeakMap<Program, ReturnType<typeof createProgramActionGate>>>();

/**
 * Asks once per program (and run, for "Once") whether it may do `action` as
 * the user; the desktop's own code passes no program (or a `trusted` one: an
 * app's factory Program) and is not asked. A
 * refusal, or a program with no name at all, is a PermissionError. A program
 * with a name but no file (an unsaved project) is asked every run: two
 * unsaved "Form1"s must not share a grant.
 */
export async function checkProgramMay(
  program: Program | undefined,
  action: ProgramAction,
  {
    key,
    path,
  }: {
    /** What the answer is saved under, when that is not its name and folder. */
    readonly key?: string;
    /** The file it is about, which the question names. */
    readonly path?: string;
  } = {},
): Promise<void> {
  if (!program || cameWithYore(program)) return;
  const spec = programSpec(program);
  if (!spec.title && !spec.path)
    throw new PermissionError(
      `a program with no name cannot be allowed to ${PROGRAM_ACTIONS[action].doing}`,
    );
  let gates = actionGates.get(action);
  if (!gates) actionGates.set(action, (gates = new WeakMap()));
  let gate = gates.get(program);
  const byPlace = programActionKey(action, spec);
  const transient = !spec.path && (key ?? byPlace) === byPlace;
  if (!gate) gates.set(program, (gate = createProgramActionGate(action, transient)));
  await gate.check(key ?? byPlace, action, spec.title || spec.path, path);
}

/** What a saved decision about running a script lets it do, as Settings words it. */
export const SCRIPT_RUN_DOING = "run on this computer";

/** The saved-decision key for running a program (script-run.ts): the
 *  SHA-256 of the whole of it, and what it was called when the user was asked. */
export function scriptRunKey(digest: string, name: string): string {
  return `run:${digest}/${name}`;
}

/** What an emulated program that did not come with Yore may have
 *  (sdk/system/emulated.ts): its own folder, or what the user has. */
export type EmulatedAccess = "own" | "files";

/** What a saved decision about one lets it do, as Settings words it. */
export const EMULATED_DOING: Readonly<Record<EmulatedAccess, string>> = {
  own: "run in its own folder",
  files: "run with your files, the clipboard and the network, and chat as you",
};

/** The saved-decision key for running one: what it is, and its name then. */
export function emulatedKey(access: EmulatedAccess, digest: string, name: string): string {
  return `${access === "own" ? "program" : "program-files"}:${digest}/${name}`;
}

/** The saved-decision key for a program that may use the mouse and keyboard
 *  without a question: the SHA-256 of what it was given to come back with, a
 *  secret and what it may use and see, and its name then. */
export function controlKey(digest: string, name: string): string {
  return `control:${digest}/${name}`;
}

/** What a saved "never" about a program of the computer's keeps it from, as
 *  Settings words it. */
export const ASKING_DOING = "ask to see or use your desktop";

/** The saved-decision key for a program that asks the user too often: the name
 *  the portal has for it, and what the user calls it. Only "never" is kept. */
export function askingKey(app: string, name: string): string {
  return `asking:${app}/${name}`;
}

/** Who a saved decision is about: an app scripts control, a program acting as
 *  the user, a script that may run, or an emulated program that may. */
export type SavedDecisionSubject =
  | { readonly kind: "script"; readonly digest: string; readonly name: string }
  | {
      readonly kind: "emulated";
      readonly access: EmulatedAccess;
      readonly digest: string;
      readonly name: string;
    }
  | { readonly kind: "app"; readonly appId: string }
  | { readonly kind: "asking"; readonly app: string; readonly name: string }
  | {
      readonly kind: "program";
      readonly action: ProgramAction;
      /** The program's folder ("" when it has none). */
      readonly path: string;
      /** The program's name. */
      readonly title: string;
    };

/** Reads a saved decision's key (`mail`, `chat:/Home/Documents/Wrench/Lounge`). */
export function decisionSubject(key: string): SavedDecisionSubject {
  const script = /^run:([0-9a-f]{64})\/([^]*)$/.exec(key);
  if (script) return { kind: "script", digest: script[1] ?? "", name: script[2] ?? "" };
  const emulated = /^program(-files)?:([0-9a-f]{64})\/([^]*)$/.exec(key);
  if (emulated)
    return {
      kind: "emulated",
      access: emulated[1] ? "files" : "own",
      digest: emulated[2] ?? "",
      name: emulated[3] ?? "",
    };
  const asking = /^asking:([^/]+)\/([^]*)$/.exec(key);
  if (asking) return { kind: "asking", app: asking[1] ?? "", name: asking[2] ?? "" };
  const colon = key.indexOf(":");
  const action = colon > 0 ? key.slice(0, colon) : "";
  if (!isProgramAction(action)) return { kind: "app", appId: key };
  const who = key.slice(colon + 1);
  // Kept by what the program is, not by where (`networkKey`).
  const byText = /^[0-9a-f]{64}\/([^]*)$/.exec(who);
  if (byText) return { kind: "program", action, path: "", title: byText[1] ?? "" };
  const slash = who.lastIndexOf("/");
  return slash > 0
    ? { kind: "program", action, path: who.slice(0, slash), title: who.slice(slash + 1) }
    : { kind: "program", action, path: "", title: who };
}

/** A saved permission choice ("ask" is the absence of one). */
export type SavedPermission = "always" | "never";

export interface PermissionsWorkerTransport {
  loadPermissions(): Promise<Array<{ appId: string; value: SavedPermission }>>;
  setPermission(appId: string, value: SavedPermission | "ask"): Promise<void>;
}

let permissionsTransport: PermissionsWorkerTransport | null = null;

/** What the user saved for the program that brings back what has this digest,
 *  whatever it is called now; null when nothing is. */
export async function savedControl(digest: string): Promise<SavedPermission | null> {
  const all = await loadPermissions();
  return all.find(({ appId }) => appId.startsWith(controlKey(digest, "")))?.value ?? null;
}

/** Saves that it may, and forgets the digest it had before. */
export async function allowControl(
  digest: string,
  name: string,
  instead: string | null,
): Promise<void> {
  await setPermission(controlKey(digest, name), "always");
  if (instead === null || instead === digest) return;
  for (const { appId } of await loadPermissions())
    if (appId.startsWith(controlKey(instead, ""))) await setPermission(appId, "ask");
}

/** Whether the user does not want to be asked by this program, whatever it is
 *  called now. */
export async function mayNotAsk(app: string): Promise<boolean> {
  const all = await loadPermissions();
  return all.some(({ appId, value }) => value === "never" && appId.startsWith(askingKey(app, "")));
}

/** Install the remote permissions transport for an isolated app worker realm. */
export function setPermissionsWorkerTransport(next: PermissionsWorkerTransport): () => void {
  permissionsTransport = next;
  return () => {
    if (permissionsTransport === next) permissionsTransport = null;
  };
}

/** The saved choices, sorted by app id: the Security panel's rows. */
export async function loadPermissions(): Promise<Array<{ appId: string; value: SavedPermission }>> {
  if (permissionsTransport) return permissionsTransport.loadPermissions();
  const { loadOrCreate } = await import("../../identity/internal/keys.ts");
  const map = ((await loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] || {}) as Record<
    string,
    SavedPermission
  >;
  return Object.keys(map)
    .sort()
    .flatMap((appId) => {
      const value = map[appId];
      return value === "always" || value === "never" ? [{ appId, value }] : [];
    });
}

/** Hears that a saved choice may have changed, in Settings for one. (Not in an
 *  app worker, which owns none.) */
export function onPermissionsChange(listener: () => void): () => void {
  let stop = () => {};
  let over = false;
  void import("../../identity/internal/keys.ts").then(({ onPrefsChange }) => {
    if (!over) stop = onPrefsChange(listener);
  });
  return () => {
    over = true;
    stop();
  };
}

/** Saves one app's choice; "ask" forgets the saved one. */
export async function setPermission(appId: string, value: SavedPermission | "ask"): Promise<void> {
  if (permissionsTransport) return permissionsTransport.setPermission(appId, value);
  const { loadOrCreate, setPref } = await import("../../identity/internal/keys.ts");
  const cur = {
    ...((await loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] as
      | Record<string, SavedPermission>
      | undefined),
  };
  if (value === "ask") Reflect.deleteProperty(cur, appId);
  else cur[appId] = value;
  await setPref(PERMISSIONS_PREF_KEY, cur);
}
