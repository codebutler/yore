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
import { programSpec, type Program } from "../../program/internal/program.ts";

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
  load(): PermissionsMap | undefined | Promise<PermissionsMap | undefined>;
  save(map: PermissionsMap): unknown;
  ask(appId: string, label: unknown): unknown;
  /** The refusal's message (default: the app-control wording). */
  denied?: (key: string, verb: string) => string;
}) {
  const onceGrants = new Set<string>(); // appIds granted "Once" for this gate's lifetime
  const pending = new Map<string, Promise<unknown>>(); // appId → in-flight ask() promise

  async function persist(appId: string, value: string) {
    const cur: PermissionsMap = (await load()) || {};
    await save({ ...cur, [appId]: value });
  }

  async function check(appId: string, verb: string, label: unknown = appId) {
    const map: PermissionsMap = (await load()) || {};
    const saved = map[appId];
    if (saved === "always") return;
    if (saved === "never") throw new PermissionError(denied(appId, verb));
    if (onceGrants.has(appId)) return;

    let prompt = pending.get(appId);
    if (!prompt) {
      prompt = Promise.resolve(ask(appId, label)).finally(() => pending.delete(appId));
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

  return { check };
}

/** The saved decisions, from identity prefs (one map for every kind). */
async function loadSaved(): Promise<PermissionsMap | undefined> {
  const identity = await import("../../identity/internal/keys.ts");
  // The prefs store's declared value type predates object-valued prefs.
  return (await identity.loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] as unknown as
    | PermissionsMap
    | undefined;
}

async function saveSaved(map: PermissionsMap): Promise<void> {
  const identity = await import("../../identity/internal/keys.ts");
  await identity.setPref(
    PERMISSIONS_PREF_KEY,
    // setPref's value type predates object-valued prefs; the pref store
    // persists any JSON-able value at runtime.
    map as unknown as Parameters<typeof identity.setPref>[1],
  );
}

/** The Always / Never / Once prompt, screen modal. */
async function askPermission(
  title: string,
  lead: string,
  subject: string,
  tail: string,
): Promise<unknown> {
  const { customDialog } = await import("../../dialog.ts");
  const { Box, Label: TextLabel, run } = await import("../../../gui/toolkit.ts");
  const body = new Box()
    .child(new TextLabel(lead, run(subject).bold(), tail))
    .child(
      new TextLabel()
        .text("“Always” and “Never” are remembered — change them later in Security settings.")
        .dialogNote(),
    );
  // Screen modal by design: a permission is a system-level grant, and the
  // program may be running with no window of its own at all. Esc / ×
  // resolve false → fall through to dismissal (deny once).
  return await customDialog({
    title,
    body,
    cancel: false,
    okLabel: "Always",
    extraButtons: [
      { label: "Never", value: "never" },
      { label: "Once", value: "once" },
    ],
  })
    .result()
    .then((v) => (v === true ? "always" : v));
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

/** The saved-decision key of signing as the user for one program. */
export function signingKey(program: { title: string; path: string }): string {
  return `sign:${program.path && program.title ? `${program.path}/${program.title}` : program.path || program.title}`;
}

/**
 * The gate a program passes to sign as the user (sdk/system/identity.ts's
 * `sign`): the same saved decisions as app control, keyed `sign:<program>`
 * (signingKey). One instance per program, so "Once" lasts its run.
 */
export function createSigningPermissionGate() {
  return createPermissionGate({
    load: loadSaved,
    save: saveSaved,
    ask: (_key: string, label: unknown) =>
      askPermission("Sign as You", "Allow ", String(label), " to sign messages as you?"),
    denied: (key) =>
      `${key.slice("sign:".length)} is not allowed to sign messages as you ("sign" denied)`,
  });
}

/** The saved-decision key for a program doing `action` as the user:
 *  `<action>:<folder>/<title>`, like `signingKey` (`mail:`, `nostr:`). */
export function programActionKey(action: string, program: { title: string; path: string }): string {
  return `${action}:${program.path && program.title ? `${program.path}/${program.title}` : program.path || program.title}`;
}

/**
 * A gate a program passes to act as the user in one way (send mail, post to
 * Nostr): the same saved decisions, keyed by `programActionKey`. `title` is
 * the dialog's title and `doing` finishes "Allow <program> to …?". One
 * instance per program, so "Once" lasts its run.
 */
export function createProgramActionGate(action: string, title: string, doing: string) {
  return createPermissionGate({
    load: loadSaved,
    save: saveSaved,
    ask: (_key: string, label: unknown) =>
      askPermission(title, "Allow ", String(label), ` to ${doing}?`),
    denied: (key) =>
      `${key.slice(action.length + 1)} is not allowed to ${doing} ("${action}" denied)`,
  });
}

const actionGates = new Map<string, WeakMap<Program, ReturnType<typeof createProgramActionGate>>>();

/**
 * Asks once per program (and run, for "Once") whether it may do `action` as
 * the user; the desktop's own code passes no program and is not asked. A
 * refusal, or a program with no name to remember a grant by, is a
 * PermissionError. `title`/`doing` word the dialog (createProgramActionGate).
 */
export async function checkProgramMay(
  program: Program | undefined,
  action: string,
  title: string,
  doing: string,
): Promise<void> {
  if (!program) return;
  let gates = actionGates.get(action);
  if (!gates) actionGates.set(action, (gates = new WeakMap()));
  let gate = gates.get(program);
  if (!gate) gates.set(program, (gate = createProgramActionGate(action, title, doing)));
  const spec = programSpec(program);
  if (!spec.title && !spec.path)
    throw new PermissionError(`a program with no name cannot be allowed to ${doing}`);
  await gate.check(programActionKey(action, spec), action, spec.title || spec.path);
}

/** A saved permission choice ("ask" is the absence of one). */
export type SavedPermission = "always" | "never";

/** The saved choices, sorted by app id: the Security panel's rows. */
export async function loadPermissions(): Promise<Array<{ appId: string; value: SavedPermission }>> {
  const { loadOrCreate } = await import("../../identity/internal/keys.ts");
  const map = ((await loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] || {}) as Record<
    string,
    SavedPermission
  >;
  return Object.keys(map)
    .sort()
    .map((appId) => ({ appId, value: map[appId] }));
}

/** Saves one app's choice; "ask" forgets the saved one. */
export async function setPermission(appId: string, value: SavedPermission | "ask"): Promise<void> {
  const { loadOrCreate, setPref } = await import("../../identity/internal/keys.ts");
  const cur = {
    ...((await loadOrCreate()).prefs[PERMISSIONS_PREF_KEY] as
      | Record<string, SavedPermission>
      | undefined),
  };
  if (value === "ask") delete cur[appId];
  else cur[appId] = value;
  await setPref(PERMISSIONS_PREF_KEY, cur);
}
