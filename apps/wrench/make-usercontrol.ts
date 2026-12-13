// Make UserControl (F15.4), pure: the plan for turning a selection of a
// form's controls into a new UserControl placed where they were. Headless
// (bun-tested); the view asks for the name, shows the plan and applies it as
// one undo step.
//
// What moves (plan Decision 9): the selected controls (one container's) and
// everything inside them, at their bounding box; and the handlers wired to
// their events, when a handler uses nothing the form keeps, with every
// member of the form only those handlers use (a helper they call). A handler that
// does (another control, a field, a form method) cannot be split: the
// command refuses and names what it uses. The form's other code may only
// read or write a moved control's properties: each such property becomes a
// forwarded property of the new UserControl, and the code is rewritten to go
// through the placed one. Calling a moved control's method, or handing the
// control itself around, is refused.

import { findClass, outline, tokenize } from "../../sdk/wren/runtime/code-model.ts";
import { WREN_KEYWORDS } from "../../sdk/wren/language/symbols.ts";
import { PLACED_MEMBERS } from "../../sdk/wren/runtime/prelude.ts";
import {
  CLASS_NAME_RE,
  HANDLER_RE,
  newControlId,
  nextName,
  parentMap,
  type ControlSpec,
  type ExposedProp,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  addUserControl,
  userControlCode,
  validateModuleName,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import type { ControlRegistry } from "../../sdk/wren/runtime/controls/registry.ts";
import { itemAt } from "../../sdk/std/array.ts";

export interface MakeUserControlPlan {
  readonly name: string;
  /** The new UserControl's id, and the control placing it on the form. */
  readonly unitId: string;
  readonly instanceId: string;
  readonly instanceName: string;
  /** What moves, by name. */
  readonly controls: readonly string[];
  /** The handlers that move, and the helpers only they use. */
  readonly handlers: readonly string[];
  /** The form's code that now goes through the placed one: each forwarded
   *  property's key (for `names`), its name, and the control property it
   *  forwards (`text1.text`). */
  readonly forwarded: readonly {
    readonly key: string;
    readonly name: string;
    readonly target: string;
  }[];
  /** The project with the change made. */
  readonly project: ProjectDoc;
}

export type MakeUserControlResult =
  | { readonly ok: true; readonly plan: MakeUserControlPlan }
  | { readonly ok: false; readonly reasons: readonly string[] };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The members a UserControl's base class gives every one: a forwarded
 *  property may not take their names (prelude.ts userControlBaseSource). */
const BASE_MEMBERS: ReadonlySet<string> = new Set([
  ...PLACED_MEMBERS,
  "raise",
  "controls",
  "group",
  "load",
  "toString",
]);

/** Plan Make UserControl `name` from `ids` on form `formId`. `names`
 *  renames forwarded properties by their key (the dialog's fields); a name
 *  that cannot be a member of the new class is refused. */
export function planMakeUserControl(
  types: ControlRegistry,
  project: ProjectDoc,
  formId: string,
  ids: readonly string[],
  name: string,
  names: Readonly<Record<string, string>> = {},
): MakeUserControlResult {
  const form = project.forms.find((f) => f.id === formId);
  if (!form) return { ok: false, reasons: ["That form is not in the project."] };
  const doc = form.doc;
  if (!CLASS_NAME_RE.test(name))
    return { ok: false, reasons: [`"${name}" is not a class name (start it with a capital).`] };
  const taken = validateModuleName(project, "", name);
  if (taken) return { ok: false, reasons: [taken] };

  // ── The selection: one container's controls, and what is inside them ──
  const parents = parentMap(doc.controls);
  const chosen = new Set(ids.filter((id) => doc.controls.some((c) => c.id === id)));
  if (!chosen.size) return { ok: false, reasons: ["Select the controls to make it from."] };
  const inside = (id: string, set: ReadonlySet<string>) => {
    for (let at = parents.get(id) ?? null; at !== null; at = parents.get(at) ?? null)
      if (set.has(at)) return true;
    return false;
  };
  const tops = doc.controls.filter((c) => chosen.has(c.id) && !inside(c.id, chosen));
  const firstTop = tops[0];
  if (firstTop === undefined) throw new Error("Selected controls have no top-level control");
  const container = parents.get(firstTop.id) ?? null;
  if (tops.some((c) => (parents.get(c.id) ?? null) !== container))
    return {
      ok: false,
      reasons: ["Select controls that are in one container (or all on the form)."],
    };
  const topIds = new Set(tops.map((c) => c.id));
  const moved = doc.controls.filter((c) => topIds.has(c.id) || inside(c.id, topIds));
  const movedIds = new Set(moved.map((c) => c.id));
  const movedNames = new Set(moved.map((c) => c.name));
  const kept = doc.controls.filter((c) => !movedIds.has(c.id));

  const reasons: string[] = [];
  const code = doc.code;
  const cls = findClass(outline(code), doc.form.name);
  const tokens = tokenize(code);

  // ── Handlers: wired to moved controls, using nothing the form keeps ──
  const handlerNames = new Set(moved.flatMap((c) => Object.values(c.handlers ?? {})));
  const members = (cls?.members ?? []).filter(
    (m) => m.kind === "method" || m.kind === "getter" || m.kind === "setter",
  );
  const baseName = (n: string) => n.replace(/=$/, "");
  const within = (t: { start: number }, m: { start: number; end: number }) =>
    t.start >= m.start && t.start < m.end;
  /** Where the form's code names `name` as a member of `this` (bare, or
   *  `this.name`), by token. */
  const usesOf = (name: string) =>
    tokens.filter((t, i) => {
      if (t.kind !== "ident" || t.text !== name) return false;
      const afterDot = tokens[i - 1]?.text === ".";
      return !afterDot || tokens[i - 2]?.text === "this";
    });
  const wiredElsewhere = (name: string) =>
    kept.some((c) => Object.values(c.handlers ?? {}).includes(name)) ||
    Object.values(doc.form.handlers ?? {}).includes(name) ||
    doc.commands.some((x) => x.handler === name);
  // The handlers move, and so does every member only they use (a helper
  // they call), however deep: what moves is closed over its own calls.
  const movingNames = new Set(
    members.filter((m) => m.kind === "method" && handlerNames.has(m.name)).map((m) => m.name),
  );
  for (let grew = true; grew; ) {
    grew = false;
    const ranges = members.filter((m) => movingNames.has(baseName(m.name)));
    for (const m of members) {
      const name = baseName(m.name);
      if (movingNames.has(name) || handlerNames.has(name) || wiredElsewhere(name)) continue;
      const own = members.filter((x) => baseName(x.name) === name);
      const uses = usesOf(name).filter((t) => !own.some((x) => within(t, x)));
      if (uses.length && uses.every((t) => ranges.some((r) => within(t, r)))) {
        movingNames.add(name);
        grew = true;
      }
    }
  }
  const methods = members.filter((m) => movingNames.has(baseName(m.name)));
  for (const m of methods.filter((x) => handlerNames.has(x.name))) {
    const sharers = [
      ...kept.filter((c) => Object.values(c.handlers ?? {}).includes(m.name)).map((c) => c.name),
      ...(Object.values(doc.form.handlers ?? {}).includes(m.name) ? [doc.form.name] : []),
      ...doc.commands.filter((x) => x.handler === m.name).map((x) => x.name),
    ];
    if (sharers.length)
      reasons.push(`${m.name} also handles ${sharers.join(", ")}, which stay on ${doc.form.name}.`);
  }
  const formMembers = new Set(
    (cls?.members ?? [])
      .filter((m) => !movingNames.has(baseName(m.name)))
      .map((m) => baseName(m.name)),
  );
  const keptNames = new Set([
    ...kept.map((c) => c.name),
    ...doc.commands.map((x) => x.name),
    ...doc.popups.map((x) => x.name),
  ]);
  for (const m of methods) {
    const outside = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === undefined) continue;
      if (t.kind !== "ident" || !within(t, m)) continue;
      const afterDot = tokens[i - 1]?.text === ".";
      const viaThis = afterDot && tokens[i - 2]?.text === "this";
      if (afterDot && !viaThis) continue;
      if (t.text.startsWith("_")) outside.add(t.text);
      else if (keptNames.has(t.text) || formMembers.has(t.text)) outside.add(t.text);
    }
    if (outside.size)
      reasons.push(
        `${m.name} uses ${[...outside].join(", ")}, which ${outside.size === 1 ? "stays" : "stay"} on ${doc.form.name}: it cannot move with the controls.`,
      );
  }

  // ── The form's other code: reads and writes of a moved control's property ──
  const instanceName = nextName(name, doc);
  const forwarded = new Map<string, { name: string; exposed: ExposedProp }>();
  const rewrites: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === undefined) continue;
    if (t.kind !== "ident" || !movedNames.has(t.text)) continue;
    const previous = tokens[i - 1];
    const beforePrevious = tokens[i - 2];
    if (previous?.text === "." && beforePrevious?.text !== "this") continue;
    if (methods.some((m) => within(t, m))) continue;
    const control = moved.find((c) => c.name === t.text);
    if (!control) throw new Error(`Moved control ${t.text} is no longer available`);
    const start = previous?.text === "." ? (beforePrevious?.start ?? t.start) : t.start;
    const dot = itemAt(tokens, i + 1);
    const prop = itemAt(tokens, i + 2);
    if (dot?.text !== "." || prop?.kind !== "ident") {
      reasons.push(
        `${doc.form.name}'s code uses ${t.text} itself (line ${String(t.line)}); only its properties can be forwarded.`,
      );
      continue;
    }
    if (tokens[i + 3]?.text === "(") {
      reasons.push(
        `${doc.form.name}'s code calls ${t.text}.${prop.text}() (line ${String(t.line)}); a method of a moved control cannot be forwarded.`,
      );
      continue;
    }
    if (
      !types.has(control.type) ||
      !types.type(control.type).props.some((p) => p.key === prop.text)
    ) {
      reasons.push(
        `${t.text}.${prop.text} (line ${String(t.line)}) is not a property its Properties rows have.`,
      );
      continue;
    }
    const key = `${control.id}.${prop.text}`;
    let entry = forwarded.get(key);
    if (!entry) {
      const given = names[key]?.trim();
      const as = given || `${control.name}${cap(prop.text)}`;
      entry = { name: as, exposed: { name: as, control: control.id, prop: prop.text } };
      forwarded.set(key, entry);
    }
    rewrites.push({ start, end: prop.end, text: `${instanceName}.${entry.name}` });
  }
  function forwardedTarget(key: string): string {
    const [controlId, prop] = key.split(".");
    const control = moved.find((candidate) => candidate.id === controlId);
    if (!control) throw new Error(`Forwarded property ${key} has no moved control`);
    return `${control.name}.${String(prop)}`;
  }
  // ── The forwarded properties' names: members of the new class ──
  const seen = new Set<string>();
  for (const [key, e] of forwarded) {
    const target = forwardedTarget(key);
    const why =
      !HANDLER_RE.test(e.name) || !/^[a-z]/.test(e.name)
        ? "is not a property name: start it with a lowercase letter, then letters, digits or _"
        : e.name.endsWith("_")
          ? "ends in _, which makes it private: a form could not use it"
          : WREN_KEYWORDS.has(e.name)
            ? "is a Wren keyword"
            : BASE_MEMBERS.has(e.name)
              ? `is a member every UserControl has`
              : movedNames.has(e.name)
                ? `is one of ${name}'s controls`
                : movingNames.has(e.name)
                  ? `is a member that moves to ${name}`
                  : seen.has(e.name)
                    ? "is another forwarded property's name"
                    : null;
    if (why) reasons.push(`${e.name} (for ${target}) ${why}.`);
    seen.add(e.name);
  }
  if (reasons.length) return { ok: false, reasons };

  // ── The new UserControl: the controls at their box, the handlers ──
  const bx = Math.min(...tops.map((c) => c.x));
  const by = Math.min(...tops.map((c) => c.y));
  const width = Math.max(...tops.map((c) => c.x + c.width)) - bx;
  const height = Math.max(...tops.map((c) => c.y + c.height)) - by;
  const surfaceControls = moved.map((c): ControlSpec => {
    if (!topIds.has(c.id)) return c;
    const { parent: _parent, ...rest } = c;
    return { ...rest, x: c.x - bx, y: c.y - by };
  });
  const imports = code
    .split("\n")
    .filter((l) => /^import\s/.test(l))
    .map((l) => {
      const m = /^import\s+"gui\/toolkit"\s+for\s+(.+)$/.exec(l);
      if (!m) return l;
      const names = (m[1] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((n) => n && n !== "Window" && n !== "WindowLoadEvent" && n !== "WindowUnloadEvent");
      return names.length ? `import "gui/toolkit" for ${names.join(", ")}` : "";
    })
    .filter(Boolean);
  const lineStart = (at: number) => code.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = (at: number) => {
    const n = code.indexOf("\n", at);
    return n < 0 ? code.length : n + 1;
  };
  const bodies = methods.map((m) => code.slice(lineStart(m.start), lineEnd(m.end - 1)));
  const ucCode = methods.length
    ? `${imports.length ? `${imports.join("\n")}\n\n` : ""}class ${name} is UserControl {\n${bodies.join("\n")}}\n`
    : userControlCode(name);
  const added = addUserControl(project);
  const addedControl = added.project.userControls.find((u) => u.id === added.id);
  if (!addedControl) throw new Error("Added UserControl is missing from its project");
  const base = addedControl.doc;
  const exposed = [...forwarded.values()].map((e) => e.exposed);
  const ucDoc: WindowDoc = {
    ...base,
    form: {
      ...base.form,
      name,
      text: name,
      width: Math.max(16, width),
      height: Math.max(16, height),
      ...(exposed.length ? { exposed } : {}),
    },
    controls: surfaceControls,
    code: ucCode,
  };

  // ── The form: the instance where they were, the code going through it ──
  const cuts = [
    ...methods.map((m) => ({ start: lineStart(m.start), end: lineEnd(m.end - 1), text: "" })),
    ...rewrites,
  ].sort((a, b) => b.start - a.start);
  let formCode = code;
  for (const c of cuts) formCode = formCode.slice(0, c.start) + c.text + formCode.slice(c.end);
  const instanceId = newControlId();
  const instance: ControlSpec = {
    id: instanceId,
    type: name,
    name: instanceName,
    x: bx,
    y: by,
    width,
    height,
    tabIndex: Math.min(...tops.map((c) => c.tabIndex)),
    ...(container ? { parent: container } : {}),
    props: {},
  };
  // In the stacking (and flow) order, where its first control was.
  const at = doc.controls.findIndex((c) => topIds.has(c.id));
  const formControls = [...doc.controls.slice(0, at), instance, ...doc.controls.slice(at)].filter(
    (c) => !movedIds.has(c.id),
  );
  const next: ProjectDoc = {
    ...added.project,
    forms: added.project.forms.map((f) =>
      f.id === formId ? { id: f.id, doc: { ...doc, controls: formControls, code: formCode } } : f,
    ),
    userControls: added.project.userControls.map((u) =>
      u.id === added.id ? { id: u.id, doc: ucDoc } : u,
    ),
  };
  return {
    ok: true,
    plan: {
      name,
      unitId: added.id,
      instanceId,
      instanceName,
      controls: moved.map((c) => c.name),
      handlers: methods.map((m) => m.name),
      forwarded: [...forwarded.entries()].map(([key, e]) => ({
        key,
        name: e.name,
        target: forwardedTarget(key),
      })),
      project: next,
    },
  };
}
