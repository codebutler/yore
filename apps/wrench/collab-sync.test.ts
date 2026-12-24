import assert from "node:assert/strict";
import { isUnknownArray } from "../../sdk/std/array.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Two peers, two in-process Y.Docs, no network: every sync and conflict rule
// of a Wrench YoreLink session, driven through the real stores.

import { describe, expect, test } from "bun:test";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { bindProjectSync } from "./collab-sync.ts";
import { formTypes, readProject, uniqueNames, writeProject } from "./collab-model.ts";
import {
  addForm,
  addTest,
  addUserControl,
  blankProject,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { createProjectStore, type ProjectStore } from "./project-store.ts";
import type { WrenchStore } from "./store.ts";
import { hasCode } from "./live-preview.ts";
import { changeFromElsewhere, readRunText, readUnasked, type Provenance } from "./provenance.ts";
import { effect, untrack } from "../../sdk/std/signal.ts";
import { readYaml } from "../../sdk/wren/runtime/project-yaml.ts";
/** A file's YAML as plain values, loosely typed like JSON.parse's. */

/** Two Y.Docs passing updates to each other; offline() queues them so two
 *  edits can be made "at once", online() delivers the backlog. */
function wire(a: Y.Doc, b: Y.Doc) {
  let online = true;
  const backlog: Array<[Y.Doc, Uint8Array]> = [];
  const to = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === "net") return;
    if (online) Y.applyUpdate(target, update, "net");
    else backlog.push([target, update]);
  };
  a.on("update", to(b));
  b.on("update", to(a));
  return {
    offline() {
      online = false;
    },
    online() {
      online = true;
      while (backlog.length) {
        const [target, update] = requiredFixtureValue(
          backlog.shift(),
          "apps/wrench/collab-sync.test.ts requires backlog.shift()",
        );
        Y.applyUpdate(target, update, "net");
      }
    },
  };
}

function session(initial: ProjectDoc = blankProject()) {
  const hostDoc = new Y.Doc();
  const peerDoc = new Y.Doc();
  const net = wire(hostDoc, peerDoc);
  const host = createProjectStore(initial);
  const peer = createProjectStore(blankProject("f_peer"));
  const hostSync = bindProjectSync({ ydoc: hostDoc, project: host, role: "host" });
  const peerSync = bindProjectSync({ ydoc: peerDoc, project: peer, role: "peer" });
  return { host, peer, hostDoc, peerDoc, hostSync, peerSync, net };
}

const form = (p: ProjectStore, id = p.forms.get()[0].id): WrenchStore =>
  requiredFixtureValue(p.storeOf(id), "apps/wrench/collab-sync.test.ts requires p.storeOf(id)");
const names = (s: WrenchStore) => s.doc.get().controls.map((c) => c.name);
const control = (s: WrenchStore, name: string) =>
  requiredFixtureValue(
    s.doc.get().controls.find((c) => c.name === name),
    "apps/wrench/collab-sync.test.ts requires s.doc.get().controls.find((c) => c.name === name)",
  );

function tryPlace(s: WrenchStore, type: string, x = 10, y = 10, parent?: string) {
  s.applyChange({
    type: "create",
    token: type,
    x,
    y,
    width: 80,
    height: 30,
    dragged: true,
    ...(parent ? { parent } : {}),
  });
  return s.doc.get().controls.at(-1);
}

function place(s: WrenchStore, type: string, x = 10, y = 10, parent?: string) {
  return requiredFixtureValue(
    tryPlace(s, type, x, y, parent),
    "Expected a writable designer to place a control",
  );
}

/** Both peers hold the same project. */
function converged(a: ProjectStore, b: ProjectStore) {
  expect(b.serialize()).toBe(a.serialize());
}

describe("Wrench collaboration — sync", () => {
  test("the peer receives the host's project and its edits, and the host the peer's", () => {
    const { host, peer } = session();
    expect(peer.forms.get().map((f) => f.id)).toEqual(["f_1"]);
    place(form(host), "Button");
    expect(names(form(peer))).toEqual(["button1"]);
    place(form(peer), "Text", 100, 60);
    expect(names(form(host))).toEqual(["button1", "text1"]);
    const mod = host.addModule();
    expect(peer.modules.get().map((m) => m.id)).toEqual([mod]);
    converged(host, peer);
  });

  test("a remote edit keeps the peer's unchanged objects (retained designer items)", () => {
    const { host, peer } = session();
    place(form(host), "Button");
    place(form(host), "Text", 100, 60);
    const items = form(peer).items.get();
    const label = control(form(peer), "text1");
    const button = form(host).doc.get().controls[0];
    form(host).applyChange({ type: "move", ids: [button.id], dx: 20, dy: 0 });
    const after = form(peer).items.get();
    expect(after[0]).toBe(items[0]);
    expect(after[1]).toBe(items[1]);
    expect(after[0].x).toBe(button.x + 20);
    // The label was not touched, so it is the very same object.
    expect(control(form(peer), "text1")).toBe(label);
  });

  test("a Properties preview stays local; only its commit is shared", () => {
    const { host, peer } = session();
    const button = place(form(host), "Button");
    form(host).selection.set([button.id]);
    form(host).editProperty({ key: "text", value: "Dra", phase: "preview" });
    form(host).editProperty({ key: "text", value: "Draft", phase: "preview" });
    expect(control(form(peer), "button1").props.text).toBe("button1");
    form(host).editProperty({ key: "text", value: "Done", phase: "commit" });
    expect(control(form(peer), "button1").props.text).toBe("Done");
  });

  test("a prop set back to its default leaves the Y.Doc and the file on both peers", () => {
    const { host, peer, hostDoc, peerDoc } = session();
    const button = place(form(host), "Button");
    const key = (doc: Y.Doc, k: string) =>
      requiredFixtureValue(
        requiredFixtureValue(
          formTypes(doc, "f_1"),
          'a prop set back to its default leaves the Y.Doc and the file on both peers requires formTypes(doc, "f_1")',
        ).controls.get(button.id),
        'a prop set back to its default leaves the Y.Doc and the file on both peers requires formTypes(doc, "f_1")!.controls.get(button.id)',
      ).has(k);
    // A fresh control stores no props at all.
    expect(key(hostDoc, "props:text")).toBe(false);
    form(host).selection.set([button.id]);
    form(host).editProperty({ key: "text", value: "OK", phase: "commit" });
    form(host).editProperty({ key: "tooltip", value: "Press me", phase: "commit" });
    for (const doc of [hostDoc, peerDoc]) expect(key(doc, "props:text")).toBe(true);
    expect(control(form(peer), "button1").props.text).toBe("OK");
    // The PEER resets Text to its default (the name): the key is deleted,
    // and the host reads the default back — not a stale "OK".
    form(peer).selection.set([button.id]);
    form(peer).editProperty({ key: "text", value: "button1", phase: "commit" });
    for (const doc of [hostDoc, peerDoc]) {
      expect(key(doc, "props:text")).toBe(false);
      expect(key(doc, "props:tooltip")).toBe(true);
    }
    expect(control(form(host), "button1").props.text).toBe("button1");
    const file: unknown = readYaml(host.serialize());
    assert(
      file !== null &&
        typeof file === "object" &&
        "windows" in file &&
        isUnknownArray(file.windows),
    );
    const formRecord = file.windows.at(0);
    assert(
      formRecord !== null &&
        typeof formRecord === "object" &&
        "controls" in formRecord &&
        isUnknownArray(formRecord.controls),
    );
    const controlRecord = formRecord.controls.at(0);
    assert(controlRecord !== null && typeof controlRecord === "object" && "props" in controlRecord);
    expect(controlRecord.props).toEqual({ tooltip: "Press me" });
    converged(host, peer);
  });

  test("a click-placed button keeps Hug height on both peers and in the saved file", () => {
    const { host, peer } = session();
    form(host).applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
    expect(control(form(host), "button1").props.heightSizing).toBe("hug");
    expect(control(form(peer), "button1").props.heightSizing).toBe("hug");
    const saved: unknown = readYaml(host.serialize());
    assert(
      saved !== null &&
        typeof saved === "object" &&
        "windows" in saved &&
        isUnknownArray(saved.windows),
    );
    const savedForm = saved.windows.at(0);
    assert(
      savedForm !== null &&
        typeof savedForm === "object" &&
        "controls" in savedForm &&
        isUnknownArray(savedForm.controls),
    );
    const savedControl = savedForm.controls.at(0);
    assert(savedControl !== null && typeof savedControl === "object" && "props" in savedControl);
    expect(savedControl.props).toEqual({ heightSizing: "hug" });
    converged(host, peer);
  });

  test("an omitted prop and an explicit default read the same from the Y.Doc", () => {
    const { host } = session();
    const button = place(form(host), "Button");
    const sparse = new Y.Doc();
    writeProject(sparse, null, host.snapshot());
    // A Y.Doc that spells the default out (as a hand-edited file would).
    const explicit = new Y.Doc();
    writeProject(explicit, null, host.snapshot());
    const cy = requiredFixtureValue(
      requiredFixtureValue(
        formTypes(explicit, "f_1"),
        'an omitted prop and an explicit default read the same from the Y.Doc requires formTypes(explicit, "f_1")',
      ).controls.get(button.id),
      'an omitted prop and an explicit default read the same from the Y.Doc requires formTypes(explicit, "f_1")!.controls.get(button.id)',
    );
    for (const [k, v] of Object.entries(button.props)) cy.set(`props:${k}`, v);
    requiredFixtureValue(
      formTypes(explicit, "f_1"),
      'an omitted prop and an explicit default read the same from the Y.Doc requires formTypes(explicit, "f_1")',
    ).spec.set("resizable", true);
    expect(readProject(explicit)).toEqual(readProject(sparse));
    expect(readProject(sparse)).toEqual(host.snapshot());
  });

  test("drag and drop settings sync: a control's Draggable/AllowDrop and the form's AllowDrop (F17)", () => {
    const { host, peer } = session();
    const list = place(form(host), "ListView");
    form(host).selection.set([list.id]);
    form(host).editProperty({ key: "draggable", value: true, phase: "commit" });
    form(host).editProperty({ key: "allowDrop", value: true, phase: "commit" });
    expect(control(form(peer), "listView1").props.draggable).toBe(true);
    expect(control(form(peer), "listView1").props.allowDrop).toBe(true);
    form(peer).selection.set([]);
    form(peer).editProperty({ key: "allowDrop", value: true, phase: "commit" });
    expect(form(host).doc.get().form.allowDrop).toBe(true);
    converged(host, peer);
  });

  test("drag and drop settings sync: a control's Draggable/AllowDrop and the form's AllowDrop (F17)", () => {
    const { host, peer } = session();
    const list = place(form(host), "ListView");
    form(host).selection.set([list.id]);
    form(host).editProperty({ key: "draggable", value: true, phase: "commit" });
    form(host).editProperty({ key: "allowDrop", value: true, phase: "commit" });
    expect(control(form(peer), "listView1").props.draggable).toBe(true);
    expect(control(form(peer), "listView1").props.allowDrop).toBe(true);
    form(peer).selection.set([]);
    form(peer).editProperty({ key: "allowDrop", value: true, phase: "commit" });
    expect(form(host).doc.get().form.allowDrop).toBe(true);
    converged(host, peer);
  });

  test("a bound row and a tray item sync: bind, two-way, unbind, and a component added (F16)", () => {
    const { host, peer } = session();
    const label = place(form(host), "Text");
    const id = requiredFixtureValue(
      form(host).addTrayItem("Signal", "count"),
      'a bound row and a tray item sync: bind, two-way, unbind, and a component added (F16) requires form(host).addTrayItem("Signal", "count")',
    );
    expect(form(peer).doc.get().tray).toMatchObject([{ id, kind: "Signal", name: "count" }]);
    form(host).selectObject(id);
    form(host).editProperty({ key: "value", value: "0", phase: "commit" });
    expect(
      requiredFixtureValue(
        form(peer).doc.get().tray,
        "a bound row and a tray item sync: bind, two-way, unbind, and a component added (F16) requires form(peer).doc.get().tray",
      )[0].value,
    ).toBe("0");
    form(host).selection.set([label.id]);
    expect(form(host).bindFormula("text", '"%(count.value) left"', false)).toBeNull();
    expect(control(form(peer), "text1").binds).toEqual({
      text: { formula: '"%(count.value) left"' },
    });
    expect(form(host).bindFormula("text", "count", true)).toBeNull();
    expect(control(form(peer), "text1").binds).toEqual({
      text: { formula: "count", twoWay: true },
    });
    form(peer).selection.set([control(form(peer), "text1").id]);
    expect(form(peer).unbind("text")).toBeNull();
    expect(control(form(host), "text1").binds).toBeUndefined();
    converged(host, peer);
  });

  test("a remote code edit does not cancel a local Properties preview", () => {
    const { host, peer } = session();
    const button = place(form(host), "Button");
    form(peer).selection.set([button.id]);
    form(peer).editProperty({ key: "text", value: "Draft", phase: "preview" });
    form(host).setCode(form(host).code.get() + "// host\n");
    expect(form(peer).code.get()).toContain("// host");
    expect(control(form(peer), "button1").props.text).toBe("Draft");
    form(peer).editProperty({ key: "text", value: "Final", phase: "commit" });
    expect(control(form(host), "button1").props.text).toBe("Final");
    expect(form(host).code.get()).toContain("// host");
  });

  test("a peer with no verified host is read only, code included", () => {
    const { host, peer } = session();
    peer.readOnly.set(true);
    expect(tryPlace(form(peer), "Button")).toBeUndefined();
    form(peer).setCode("nope");
    expect(peer.addModule()).toBe("");
    expect(names(form(host))).toEqual([]);
    expect(form(host).code.get()).not.toBe("nope");
    // The host's edits still arrive.
    place(form(host), "Text");
    expect(names(form(peer))).toEqual(["text1"]);
  });

  test("a remote change is reported as remote (Edit and Continue stays local)", () => {
    const { host, peer } = session();
    const seen: Array<{ remote?: boolean; synced?: boolean }> = [];
    peer.onEdit((_p, info) => seen.push(info));
    form(host).setCode(form(host).code.get() + "// x\n");
    expect(seen.at(-1)).toEqual({ synced: true, remote: true });
  });

  test("a keystroke a code editor writes into a Y.Text reaches the store after the editor's turn", async () => {
    // The code editor's binding writes typing into the Y.Text from inside the
    // editor's own update; the store takes it only once that update is done.
    const { host, peer, hostDoc, hostSync } = session();
    const text = requiredFixtureValue(
      hostSync.codeText("f_1"),
      'a keystroke a code editor writes into a Y.Text reaches the store after the editor\'s turn requires hostSync.codeText("f_1")',
    );
    const editor = {}; // stands in for y-codemirror's origin
    hostDoc.transact(() => {
      text.insert(text.length, "// typed\n");
    }, editor);
    expect(form(host).code.get()).not.toContain("// typed");
    expect(form(peer).code.get()).toContain("// typed");
    await Promise.resolve();
    expect(form(host).code.get()).toContain("// typed");
    converged(host, peer);
  });

  test("forms added and removed on one peer arrive on the other, tabs follow", () => {
    const { host, peer } = session();
    const two = host.addForm();
    expect(peer.forms.get().map((f) => f.id)).toEqual(["f_1", two]);
    peer.openDesign(two);
    host.removeForm(two);
    expect(peer.forms.get().map((f) => f.id)).toEqual(["f_1"]);
    expect(peer.tabs.get().some((t) => t.unit === two)).toBe(false);
  });
});

describe("Wrench collaboration — undo is per peer", () => {
  test("undo reverts this peer's step and leaves the other peer's", () => {
    const { host, peer } = session();
    place(form(host), "Button");
    place(form(peer), "Text", 100, 60);
    expect(form(host).history.canUndo()).toBe(true);
    form(host).history.undo();
    expect(names(form(host))).toEqual(["text1"]);
    expect(names(form(peer))).toEqual(["text1"]);
    form(host).history.redo();
    expect(names(form(peer)).sort()).toEqual(["button1", "text1"]);
  });

  test("a new handler's wiring and method reach the peer; a rename leaves the method alone", () => {
    const { host, peer } = session();
    const button = place(form(host), "Button");
    form(host).ensureHandler("button1", "Click");
    expect(control(form(peer), "button1").handlers).toEqual({ Click: "button1Click" });
    expect(form(peer).code.get()).toContain("button1Click(e as PressSample(of Button))");
    expect(form(host).renameObject(button.id, "ok")).toBeNull();
    expect(control(form(peer), "ok").handlers).toEqual({ Click: "button1Click" });
    expect(form(peer).code.get()).toContain("button1Click(e as PressSample(of Button))");
    form(host).history.undo();
    expect(control(form(peer), "button1")).toBeDefined();
  });

  test("steps carry names across undo and redo (the History panel's contract)", () => {
    const { host, hostSync } = session();
    place(form(host), "Button");
    place(form(host), "Text");
    const history = requiredFixtureValue(
      hostSync.history("f_1"),
      'steps carry names across undo and redo (the History panel\'s contract) requires hostSync.history("f_1")',
    );
    const before = history.timeline().steps.map((s) => s.id);
    expect(before).toHaveLength(2);
    form(host).history.undo();
    expect(history.timeline().steps.map((s) => s.id)).toEqual(before);
    expect(history.timeline().position).toBe(1);
  });
});

describe("Wrench collaboration — conflicts", () => {
  test("different properties of one control, changed at once, both stick", () => {
    const { host, peer, net } = session();
    const button = place(form(host), "Button");
    net.offline();
    form(host).applyChange({ type: "move", ids: [button.id], dx: 30, dy: 0 });
    form(peer).selection.set([button.id]);
    form(peer).editProperty({ key: "text", value: "Go", phase: "commit" });
    net.online();
    expect(control(form(host), "button1").x).toBe(button.x + 30);
    expect(control(form(host), "button1").props.text).toBe("Go");
    converged(host, peer);
  });

  test("the same property changed at once: one value wins, on both", () => {
    const { host, peer, net } = session();
    const button = place(form(host), "Button");
    net.offline();
    form(host).selection.set([button.id]);
    form(host).editProperty({ key: "text", value: "Host", phase: "commit" });
    form(peer).selection.set([button.id]);
    form(peer).editProperty({ key: "text", value: "Peer", phase: "commit" });
    net.online();
    expect(["Host", "Peer"]).toContain(control(form(host), "button1").props.text);
    converged(host, peer);
  });

  test("two peers rename the same control at once: one name wins; its wiring is intact", () => {
    const { host, peer, net } = session();
    const button = place(form(host), "Button");
    form(host).ensureHandler("button1", "Click");
    form(host).ensureHandler("button1", "Focus");
    net.offline();
    expect(form(host).renameObject(button.id, "ok")).toBeNull();
    expect(form(peer).renameObject(button.id, "cancel")).toBeNull();
    net.online();
    const won = form(host).doc.get().controls[0].name;
    expect(["ok", "cancel"]).toContain(won);
    for (const side of [host, peer]) {
      expect(control(form(side), won).handlers).toEqual({
        Click: "button1Click",
        Focus: "button1Focus",
      });
      expect(form(side).code.get()).toContain("button1Focus(e as WidgetFocusEvent(of Button))");
    }
    converged(host, peer);
  });

  test("two peers rename the same form at once: the class line is clean", () => {
    const { host, peer, net } = session();
    net.offline();
    expect(form(host).renameObject("", "Main")).toBeNull();
    expect(form(peer).renameObject("", "Start")).toBeNull();
    net.online();
    const won = form(host).doc.get().form.name;
    expect(form(host).code.get()).toContain(`class ${won} is Window`);
    converged(host, peer);
  });

  test("deleting a container another peer is filling: delete wins, the newcomer lands on the form where it was", () => {
    const { host, peer, net } = session();
    const box = place(form(host), "Frame", 40, 40);
    requiredFixtureValue(
      host.storeOf("f_1"),
      'deleting a container another peer is filling: delete wins, the newcomer lands on the form where it was requires host.storeOf("f_1")',
    ).applyChange({
      type: "resize",
      id: box.id,
      handle: "se",
      x: 40,
      y: 40,
      width: 200,
      height: 150,
    });
    const inside = place(form(host), "Text", 60, 70, box.id);
    expect(inside.parent).toBe(box.id);
    net.offline();
    // The host deletes the Frame (and the label it knows is in it)…
    form(host).selection.set([box.id]);
    form(host).deleteSelection();
    // …while the peer moves the label and draws a button into the box.
    form(peer).applyChange({ type: "move", ids: [inside.id], dx: 5, dy: 0 });
    const newcomer = place(form(peer), "Button", 50, 60, box.id);
    const at = { x: 40 + newcomer.x, y: 40 + newcomer.y };
    net.online();
    for (const side of [host, peer]) {
      expect(names(form(side))).toEqual([newcomer.name]);
      const c = control(form(side), newcomer.name);
      expect(c.parent).toBeUndefined();
      expect({ x: c.x, y: c.y }).toEqual(at);
    }
    converged(host, peer);
  });

  test("concurrent code edits on the same handler both land, character by character", () => {
    const { host, peer, net } = session();
    place(form(host), "Button");
    form(host).ensureHandler("button1", "Click");
    const code = form(host).code.get();
    const body = code.indexOf("button1_Click() {") + "button1_Click() {".length;
    net.offline();
    form(host).setCode(code.slice(0, body) + "\n    System.print(1)" + code.slice(body));
    form(peer).setCode(code.slice(0, body) + "\n    System.print(2)" + code.slice(body));
    net.online();
    const merged = form(host).code.get();
    expect(merged).toContain("System.print(1)");
    expect(merged).toContain("System.print(2)");
    converged(host, peer);
  });

  test("two peers each add a control at once: the host keeps names unique", () => {
    const { host, peer, net } = session();
    net.offline();
    place(form(host), "Button");
    place(form(peer), "Button", 200, 100);
    net.online();
    const got = names(form(host)).sort();
    expect(got).toEqual(["button1", "button2"]);
    expect(new Set(names(form(peer)))).toEqual(new Set(got));
    // The renamed control's caption followed its name.
    for (const c of form(host).doc.get().controls) expect(c.props.text).toBe(c.name);
    converged(host, peer);
  });

  test("two peers add button1 to different forms at once: both keep it (names are per form)", () => {
    const { host, peer, net } = session(addForm(blankProject(), "f_2").project);
    net.offline();
    place(form(host, "f_1"), "Button");
    place(form(peer, "f_2"), "Button", 200, 100);
    net.online();
    expect(names(form(host, "f_1"))).toEqual(["button1"]);
    expect(names(form(host, "f_2"))).toEqual(["button1"]);
    converged(host, peer);
  });

  test("a concurrent add and reorder keep every control exactly once", () => {
    const { host, peer, net } = session();
    const a = place(form(host), "Button");
    place(form(host), "Text", 100, 10);
    net.offline();
    form(host).selection.set([a.id]);
    form(host).bringToFront();
    form(peer).selection.set([a.id]);
    form(peer).bringToFront();
    place(form(peer), "Input", 10, 100);
    net.online();
    const ids = form(host)
      .doc.get()
      .controls.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(3);
    converged(host, peer);
  });
});

describe("Wrench collaboration — the model", () => {
  test("a project round-trips through the Y.Doc", () => {
    const store = createProjectStore(blankProject());
    place(form(store), "Button");
    const box = place(form(store), "Frame", 100, 100);
    place(form(store), "Text", 110, 120, box.id);
    store.addModule();
    const ydoc = new Y.Doc();
    writeProject(ydoc, null, store.snapshot());
    expect(readProject(ydoc)).toEqual(store.snapshot());
  });

  test("embedded resources survive a collaboration round-trip", () => {
    const project = {
      ...blankProject(),
      resources: [{ name: "data.json", base64: "e30=" }],
    };
    const ydoc = new Y.Doc();
    writeProject(ydoc, null, project);
    expect(readProject(ydoc)?.resources).toEqual(project.resources);
  });

  test("saving an embedded resource reaches a collaborating peer", () => {
    const { host, peer } = session({
      ...blankProject(),
      resources: [{ name: "data.json", base64: "e30=" }],
    });
    expect(host.setResource("data.json", new TextEncoder().encode('{"answer":42}'))).toBeNull();
    converged(host, peer);
  });

  test("a field this module never names syncs, a nested map one entry at a time", () => {
    // F11 adds a control group and per-event handler names to the file
    // format. Nothing here lists fields: what the file record holds syncs as
    // it is; two peers setting different handlers of one control both stick.
    const store = createProjectStore(blankProject());
    const button = place(form(store), "Button");
    const base = store.snapshot();
    const withFields = (handlers: Record<string, string>): ProjectDoc => ({
      ...base,
      forms: base.forms.map((f) => ({
        id: f.id,
        doc: {
          ...f.doc,
          controls: f.doc.controls.map((c) => ({
            ...c,
            handlers,
            props: { ...c.props, group: "Digits" },
          })),
        },
      })),
    });
    const a = new Y.Doc();
    const b = new Y.Doc();
    writeProject(a, null, base);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    writeProject(a, base, withFields({ Click: "Digit_Click" }));
    writeProject(b, base, withFields({ GotFocus: "Digit_Focus" }));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    for (const doc of [a, b]) {
      const fields = requiredFixtureValue(
        requiredFixtureValue(
          formTypes(doc, "f_1"),
          'a field this module never names syncs, a nested map one entry at a time requires formTypes(doc, "f_1")',
        ).controls.get(button.id),
        'a field this module never names syncs, a nested map one entry at a time requires formTypes(doc, "f_1")!.controls.get(button.id)',
      ).toJSON();
      expect(fields["props:group"]).toBe("Digits");
      expect(fields["handlers:Click"]).toBe("Digit_Click");
      expect(fields["handlers:GotFocus"]).toBe("Digit_Focus");
    }
  });

  test("a control's state looks sync one key per field, and two peers' different states both stick", () => {
    const store = createProjectStore(blankProject());
    const button = place(form(store), "Button");
    const base = store.snapshot();
    const withStates = (states: ProjectDoc["forms"][number]["doc"]["controls"][number]["states"]) =>
      ({
        ...base,
        forms: base.forms.map((f) => ({
          id: f.id,
          doc: { ...f.doc, controls: f.doc.controls.map((c) => ({ ...c, states })) },
        })),
      }) as ProjectDoc;
    const a = new Y.Doc();
    const b = new Y.Doc();
    writeProject(a, null, base);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    writeProject(a, base, withStates({ hover: { foreground: "accent", underline: true } }));
    writeProject(b, base, withStates({ selected: { background: "accent@0.28" } }));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    for (const doc of [a, b]) {
      expect(
        requiredFixtureValue(
          requiredFixtureValue(
            formTypes(doc, "f_1"),
            "a control's state looks sync one key per field, and two peers' different states both stick requires formTypes(doc, \"f_1\")",
          ).controls.get(button.id),
          "a control's state looks sync one key per field, and two peers' different states both stick requires formTypes(doc, \"f_1\")!.controls.get(button.id)",
        ).toJSON(),
      ).toMatchObject({
        "states:hover:foreground": "accent",
        "states:hover:underline": true,
        "states:selected:background": "accent@0.28",
      });
      const control = requiredFixtureValue(
        readProject(doc),
        "a control's state looks sync one key per field, and two peers' different states both stick requires readProject(doc)",
      ).forms[0].doc.controls[0];
      expect(control.states).toEqual({
        hover: { foreground: "accent", underline: true },
        selected: { background: "accent@0.28" },
      });
    }
  });

  test("two peers editing different fields of the same state look both stick", () => {
    const { host, peer, net } = session();
    const button = place(form(host), "Button");
    form(host).selection.set([button.id]);
    expect(form(host).setStateLook("hover", true)).toBeNull();
    expect(
      form(host).editProperty({ key: "state:hover:background", value: "accent", phase: "commit" }),
    ).toBeNull();
    form(peer).selection.set([button.id]);
    net.offline();
    expect(
      form(host).editProperty({ key: "state:hover:foreground", value: "danger", phase: "commit" }),
    ).toBeNull();
    expect(
      form(peer).editProperty({ key: "state:hover:underline", value: true, phase: "commit" }),
    ).toBeNull();
    net.online();
    for (const p of [host, peer])
      expect(control(form(p), "button1").states).toEqual({
        hover: { background: "accent", foreground: "danger", underline: true },
      });
    converged(host, peer);
  });

  test("a state look written as one blob (before leaf keys) still reads, and a later edit replaces it", () => {
    const store = createProjectStore(blankProject());
    const button = place(form(store), "Button");
    const base = store.snapshot();
    const doc = new Y.Doc();
    writeProject(doc, null, base);
    // As a peer of the previous version stored it.
    requiredFixtureValue(
      requiredFixtureValue(
        formTypes(doc, "f_1"),
        'a state look written as one blob (before leaf keys) still reads, and a later edit replaces it requires formTypes(doc, "f_1")',
      ).controls.get(button.id),
      'a state look written as one blob (before leaf keys) still reads, and a later edit replaces it requires formTypes(doc, "f_1")!.controls.get(button.id)',
    ).set("states:hover", { foreground: "accent" });
    const read = requiredFixtureValue(
      readProject(doc),
      "a state look written as one blob (before leaf keys) still reads, and a later edit replaces it requires readProject(doc)",
    );
    expect(read.forms[0].doc.controls[0].states).toEqual({ hover: { foreground: "accent" } });
    const edited = {
      ...read,
      forms: read.forms.map((f) => ({
        id: f.id,
        doc: {
          ...f.doc,
          controls: f.doc.controls.map((c) => ({
            ...c,
            states: { hover: { foreground: "accent", underline: true } },
          })),
        },
      })),
    } as ProjectDoc;
    writeProject(doc, read, edited);
    const fields = requiredFixtureValue(
      requiredFixtureValue(
        formTypes(doc, "f_1"),
        'a state look written as one blob (before leaf keys) still reads, and a later edit replaces it requires formTypes(doc, "f_1")',
      ).controls.get(button.id),
      'a state look written as one blob (before leaf keys) still reads, and a later edit replaces it requires formTypes(doc, "f_1")!.controls.get(button.id)',
    ).toJSON();
    expect(
      Object.keys(fields)
        .filter((k) => k.startsWith("states:"))
        .sort(),
    ).toEqual(["states:hover:foreground", "states:hover:underline"]);
    expect(
      requiredFixtureValue(
        readProject(doc),
        "a state look written as one blob (before leaf keys) still reads, and a later edit replaces it requires readProject(doc)",
      ).forms[0].doc.controls[0].states,
    ).toEqual({
      hover: { foreground: "accent", underline: true },
    });
  });

  test("a look with no field yet reaches the peer, survives the peer's other edits, and is an undo step", () => {
    const { host, peer, hostSync } = session();
    const button = place(form(host), "Button");
    const other = place(form(host), "Text", 100, 60);
    form(host).selection.set([button.id]);
    expect(form(host).setStateLook("hover", true)).toBeNull();
    expect(control(form(host), "button1").states).toEqual({ hover: {} });
    expect(control(form(peer), "button1").states).toEqual({ hover: {} });
    // The peer moves an unrelated control; the host's empty look stays.
    form(peer).applyChange({ type: "move", ids: [other.id], dx: 10, dy: 0 });
    expect(control(form(host), "button1").states).toEqual({ hover: {} });
    expect(control(form(peer), "button1").states).toEqual({ hover: {} });
    converged(host, peer);
    // The shared history named the step, and undoing it reaches the peer.
    const labels = requiredFixtureValue(
      hostSync.history("f_1"),
      'a look with no field yet reaches the peer, survives the peer\'s other edits, and is an undo step requires hostSync .history("f_1")',
    )
      .timeline()
      .steps.map((s) => s.label);
    expect(labels).toContain("Add Hover Look");
    form(host).history.undo();
    expect(control(form(host), "button1").states).toBeUndefined();
    expect(control(form(peer), "button1").states).toBeUndefined();
  });

  test("an adaptive state colour and the removal of a look reach the peer", () => {
    const store = createProjectStore(blankProject());
    const button = place(form(store), "Button");
    const base = store.snapshot();
    const withStates = (
      states: ProjectDoc["forms"][number]["doc"]["controls"][number]["states"],
    ): ProjectDoc =>
      ({
        ...base,
        forms: base.forms.map((f) => ({
          id: f.id,
          doc: { ...f.doc, controls: f.doc.controls.map((c) => ({ ...c, states })) },
        })),
      }) as ProjectDoc;
    const a = new Y.Doc();
    const b = new Y.Doc();
    writeProject(a, null, base);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const both = withStates({
      hover: { background: "#336699/#88aadd" },
      selected: { underline: true },
    });
    writeProject(a, base, both);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(
      requiredFixtureValue(
        readProject(b),
        "an adaptive state colour and the removal of a look reach the peer requires readProject(b)",
      ).forms[0].doc.controls[0].states,
    ).toEqual(both.forms[0].doc.controls[0].states);
    // The host removes the Selected look; the peer sees the key go.
    const without = withStates({ hover: { background: "#336699/#88aadd" } });
    writeProject(a, both, without);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const fields = requiredFixtureValue(
      requiredFixtureValue(
        formTypes(b, "f_1"),
        'an adaptive state colour and the removal of a look reach the peer requires formTypes(b, "f_1")',
      ).controls.get(button.id),
      'an adaptive state colour and the removal of a look reach the peer requires formTypes(b, "f_1")!.controls.get(button.id)',
    ).toJSON();
    expect(Object.keys(fields).filter((k) => k.startsWith("states:selected"))).toEqual([]);
    expect(
      requiredFixtureValue(
        readProject(b),
        "an adaptive state colour and the removal of a look reach the peer requires readProject(b)",
      ).forms[0].doc.controls[0].states,
    ).toEqual({
      hover: { background: "#336699/#88aadd" },
    });
    writeProject(a, without, base);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(
      requiredFixtureValue(
        readProject(b),
        "an adaptive state colour and the removal of a look reach the peer requires readProject(b)",
      ).forms[0].doc.controls[0].states,
    ).toBeUndefined();
  });
});

describe("Wrench collaboration — commands, toolbar, title list, popups", () => {
  const menu = (s: WrenchStore, name: string) =>
    requiredFixtureValue(
      s.doc.get().commands.find((m) => m.name === name),
      "apps/wrench/collab-sync.test.ts requires s.doc.get().commands.find((m) => m.name === name)",
    );
  /** File ▸ New, Open; View. */
  function fileMenu(s: WrenchStore) {
    const file = requiredFixtureValue(
      s.addCommand(null, 0),
      "apps/wrench/collab-sync.test.ts requires s.addCommand(null, 0)",
    );
    s.setCommandProp(file, "text", "File");
    for (const text of ["New", "Open"]) {
      const id = requiredFixtureValue(
        s.addCommand(file, 9),
        "apps/wrench/collab-sync.test.ts requires s.addCommand(file, 9)",
      );
      s.setCommandProp(id, "text", text);
    }
    const view = requiredFixtureValue(
      s.addCommand(null, 1),
      "apps/wrench/collab-sync.test.ts requires s.addCommand(null, 1)",
    );
    s.setCommandProp(view, "text", "View");
    return file;
  }

  test("a command tree built on one peer arrives on the other, submenus included", () => {
    const { host, peer } = session();
    fileMenu(form(host));
    expect(
      form(peer)
        .doc.get()
        .commands.map((m) => m.name),
    ).toEqual(["file", "fileNew", "fileOpen", "view"]);
    expect(menu(form(peer), "fileOpen").parent).toBe(menu(form(peer), "file").id);
    converged(host, peer);
  });

  test("two peers editing different items at once both stick", () => {
    const { host, peer, net } = session();
    const file = fileMenu(form(host));
    net.offline();
    // The host reorders File's submenu; the peer checks View and renames Open.
    form(host).stepCommand(menu(form(host), "fileOpen").id, "up");
    form(peer).setCommandProp(menu(form(peer), "view").id, "checked", true);
    form(peer).setCommandProp(menu(form(peer), "fileOpen").id, "text", "Open…");
    net.online();
    for (const s of [form(host), form(peer)]) {
      const kids = s.doc.get().commands.filter((m) => m.parent === file);
      expect(kids.map((m) => m.text)).toEqual(["Open…", "New"]);
      expect(menu(s, "view").checked).toBe(true);
    }
    converged(host, peer);
  });

  test("a submenu deleted while the other peer adds to it: the new item survives at the top", () => {
    const { host, peer, net } = session();
    const file = fileMenu(form(host));
    net.offline();
    form(host).deleteCommands([file]);
    const added = requiredFixtureValue(
      form(peer).addCommand(file, 0),
      "a submenu deleted while the other peer adds to it: the new item survives at the top requires form(peer).addCommand(file, 0)",
    );
    net.online();
    for (const s of [form(host), form(peer)]) {
      const item = requiredFixtureValue(
        s.doc.get().commands.find((m) => m.id === added),
        "a submenu deleted while the other peer adds to it: the new item survives at the top requires s.doc.get().commands.find((m) => m.id === added)",
      );
      expect(item.parent).toBeUndefined();
      expect(s.doc.get().commands.some((m) => m.id === file)).toBe(false);
    }
    converged(host, peer);
  });

  test("the same new name on both peers is made unique by the host", () => {
    const { host, peer, net } = session();
    net.offline();
    form(host).addCommand(null, 0);
    form(peer).addCommand(null, 0);
    net.online();
    const names = form(host)
      .doc.get()
      .commands.map((m) => m.name);
    expect(new Set(names).size).toBe(2);
    converged(host, peer);
  });

  test("two peers each adding a command at once both keep theirs", () => {
    const { host, peer, net } = session();
    net.offline();
    const a = requiredFixtureValue(
      form(host).addCommand(null, 0),
      "two peers each adding a command at once both keep theirs requires form(host).addCommand(null, 0)",
    );
    form(host).setCommandProp(a, "text", "Alpha");
    const b = requiredFixtureValue(
      form(peer).addCommand(null, 0),
      "two peers each adding a command at once both keep theirs requires form(peer).addCommand(null, 0)",
    );
    form(peer).setCommandProp(b, "text", "Beta");
    net.online();
    for (const s of [form(host), form(peer)])
      expect(
        s.doc
          .get()
          .commands.map((m) => m.text)
          .sort(),
      ).toEqual(["Alpha", "Beta"]);
    converged(host, peer);
  });

  test("the title list, toolbar and popups reach the other peer and a fresh reader", () => {
    const { host, peer, hostDoc } = session();
    const f = form(host);
    for (const text of ["Save", "Open"])
      f.setCommandProp(
        requiredFixtureValue(
          f.addCommand(null, 9),
          "the title list, toolbar and popups reach the other peer and a fresh reader requires f.addCommand(null, 9)",
        ),
        "text",
        text,
      );
    expect(f.setTitleCommands(["save", "separator", "open"])).toBe(true);
    expect(f.setToolbar({ entries: ["open", "space", "save"], labels: "icons-and-text" })).toBe(
      true,
    );
    const pop = requiredFixtureValue(
      f.addPopup(),
      "the title list, toolbar and popups reach the other peer and a fresh reader requires f.addPopup()",
    );
    expect(f.setPopupItems(pop, ["save", "separator", "open"])).toBe(true);
    const there = form(peer).doc.get();
    expect(there.titleCommands).toEqual(["save", "separator", "open"]);
    expect(there.toolbar).toEqual({ entries: ["open", "space", "save"], labels: "icons-and-text" });
    expect(there.popups.map((p) => p.items)).toEqual([["save", "separator", "open"]]);
    // A peer joining later reads the same from the Y.Doc alone.
    const doc = requiredFixtureValue(
      readProject(hostDoc),
      "the title list, toolbar and popups reach the other peer and a fresh reader requires readProject(hostDoc)",
    ).forms[0].doc;
    expect(doc.toolbar).toEqual(there.toolbar);
    expect(doc.popups).toEqual(there.popups);
    expect(doc.titleCommands).toEqual(there.titleCommands);
    converged(host, peer);
  });

  test("a toolbar edit while the other peer renames the command converges with the new name", () => {
    const { host, peer, net } = session();
    const f = form(host);
    for (const text of ["Save", "Open"])
      f.setCommandProp(
        requiredFixtureValue(
          f.addCommand(null, 9),
          "a toolbar edit while the other peer renames the command converges with the new name requires f.addCommand(null, 9)",
        ),
        "text",
        text,
      );
    f.setToolbar({ entries: ["save", "open"], labels: "icons" });
    f.setTitleCommands(["save"]);
    const popup = requiredFixtureValue(
      f.addPopup(),
      "a toolbar edit while the other peer renames the command converges with the new name requires f.addPopup()",
    );
    f.setPopupItems(popup, ["save"]);
    net.offline();
    // The peer renames Save; the host reorders the toolbar around it and
    // edits the title list and the popup.
    form(peer).setCommandProp(menu(form(peer), "save").id, "name", "store");
    f.setToolbar({ entries: ["open", "space", "save"], labels: "icons" });
    f.setTitleCommands(["open", "save"]);
    f.setPopupItems(popup, ["open", "save"]);
    net.online();
    for (const s of [form(host), form(peer)]) {
      const d = s.doc.get();
      expect(d.commands.map((m) => m.name)).toEqual(["store", "open"]);
      expect(d.toolbar.entries).toEqual(["open", "space", "store"]);
      expect(d.titleCommands).toEqual(["open", "store"]);
      expect(d.popups[0].items).toEqual(["open", "store"]);
    }
    converged(host, peer);
  });

  test("a command deleted by one peer leaves no dangling reference on the other", () => {
    const { host, peer, net } = session();
    const f = form(host);
    for (const text of ["Save", "Open"])
      f.setCommandProp(
        requiredFixtureValue(
          f.addCommand(null, 9),
          "a command deleted by one peer leaves no dangling reference on the other requires f.addCommand(null, 9)",
        ),
        "text",
        text,
      );
    f.setToolbar({ entries: ["save", "open"], labels: "icons" });
    net.offline();
    form(peer).deleteCommands([menu(form(peer), "save").id]);
    f.setToolbar({ entries: ["open", "save"], labels: "icons" });
    net.online();
    for (const s of [form(host), form(peer)]) expect(s.doc.get().toolbar.entries).toEqual(["open"]);
    converged(host, peer);
  });

  test("two clashing commands keep their own toolbar entries when the host renames one", () => {
    const { host, peer, net } = session();
    net.offline();
    const a = requiredFixtureValue(
      form(host).addCommand(null, 0),
      "two clashing commands keep their own toolbar entries when the host renames one requires form(host).addCommand(null, 0)",
    );
    form(host).setToolbar({ entries: ["newCommand"], labels: "icons" });
    const b = requiredFixtureValue(
      form(peer).addCommand(null, 0),
      "two clashing commands keep their own toolbar entries when the host renames one requires form(peer).addCommand(null, 0)",
    );
    form(peer).setToolbar({ entries: ["newCommand"], labels: "icons" });
    net.online();
    const lower = a < b ? a : b;
    for (const s of [form(host), form(peer)]) {
      const d = s.doc.get();
      expect(
        requiredFixtureValue(
          d.commands.find((m) => m.id === lower),
          "two clashing commands keep their own toolbar entries when the host renames one requires d.commands.find((m) => m.id === lower)",
        ).name,
      ).toBe("newCommand");
      expect(d.toolbar.entries.slice().sort()).toEqual(["newCommand", "newCommand1"]);
      // Each entry still points at the command it was added for.
      const higher = requiredFixtureValue(
        d.commands.find((m) => m.id !== lower),
        "two clashing commands keep their own toolbar entries when the host renames one requires d.commands.find((m) => m.id !== lower)",
      );
      expect(higher.name).toBe("newCommand1");
    }
    converged(host, peer);
  });

  test("uniqueNames on a one-step merge renames a clashing command's references with it", () => {
    // Both peers added "newCommand" and put it in their toolbar, title list
    // and a popup; the merge arrives as ONE update, so no read ever sees the
    // commands apart from the references.
    const store = createProjectStore(blankProject());
    const base = store.snapshot();
    const a = new Y.Doc();
    const b = new Y.Doc();
    writeProject(a, null, base);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const withCommand = (id: string): ProjectDoc => ({
      ...base,
      forms: base.forms.map((f) => ({
        id: f.id,
        doc: {
          ...f.doc,
          commands: [
            {
              id,
              name: "newCommand",
              text: "New Command",
              icon: null,
              group: "",
              shortcut: null,
              toggle: false,
              checked: false,
              enabled: true,
              visible: true,
              handler: null,
            },
          ],
          titleCommands: ["newCommand"],
          toolbar: { entries: ["newCommand"], labels: "icons" as const },
          popups: [{ id: `p_${id}`, name: `popup_${id}`, items: ["newCommand"] }],
        },
      })),
    });
    writeProject(a, base, withCommand("m_a"));
    writeProject(b, base, withCommand("m_b"));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    const merged = requiredFixtureValue(
      readProject(a),
      "uniqueNames on a one-step merge renames a clashing command's references with it requires readProject(a)",
    );
    const fixed = uniqueNames(merged, a);
    const d = fixed.forms[0].doc;
    const nameOf = (id: string) =>
      requiredFixtureValue(
        d.commands.find((m) => m.id === id),
        "uniqueNames on a one-step merge renames a clashing command's references with it requires d.commands.find((m) => m.id === id)",
      ).name;
    expect(nameOf("m_a")).toBe("newCommand");
    expect(nameOf("m_b")).toBe("newCommand1");
    expect(d.titleCommands.slice().sort()).toEqual(["newCommand", "newCommand1"]);
    expect(d.toolbar.entries.slice().sort()).toEqual(["newCommand", "newCommand1"]);
    // Each popup lists the command that was added next to it.
    const items = (pid: string) =>
      requiredFixtureValue(
        d.popups.find((q) => q.id === pid),
        "uniqueNames on a one-step merge renames a clashing command's references with it requires d.popups.find((q) => q.id === pid)",
      ).items;
    expect(items("p_m_a")).toEqual(["newCommand"]);
    expect(items("p_m_b")).toEqual(["newCommand1"]);
    // Written back, the stored references still point at the same commands.
    writeProject(a, merged, fixed);
    expect(
      requiredFixtureValue(
        readProject(a),
        "uniqueNames on a one-step merge renames a clashing command's references with it requires readProject(a)",
      ).forms[0].doc.toolbar,
    ).toEqual(d.toolbar);
    expect(
      requiredFixtureValue(
        readProject(a),
        "uniqueNames on a one-step merge renames a clashing command's references with it requires readProject(a)",
      ).forms[0].doc.popups,
    ).toEqual(d.popups);
  });

  test("a menu edit is this peer's undo step", () => {
    const { host, peer } = session();
    const file = fileMenu(form(host));
    form(peer).setCommandProp(file, "enabled", false);
    expect(menu(form(host), "file").enabled).toBe(false);
    expect(form(peer).history.undo()).toBe(true);
    expect(menu(form(host), "file").enabled).toBe(true);
    converged(host, peer);
  });

  /** Save and Open, with a toolbar, title list and popup naming both. */
  function referenced(host: WrenchStore) {
    for (const text of ["Save", "Open"])
      host.setCommandProp(
        requiredFixtureValue(
          host.addCommand(null, 9),
          "apps/wrench/collab-sync.test.ts requires host.addCommand(null, 9)",
        ),
        "text",
        text,
      );
    host.setToolbar({ entries: ["save", "open"], labels: "icons" });
    host.setTitleCommands(["save", "open"]);
    const popup = requiredFixtureValue(
      host.addPopup(),
      "apps/wrench/collab-sync.test.ts requires host.addPopup()",
    );
    host.setPopupItems(popup, ["save", "open"]);
    return popup;
  }

  test("a toolbar, title list or popup edit is this peer's undo step, and redoes", () => {
    const { host, peer } = session();
    const popup = referenced(form(host));
    const there = form(peer);
    const read = (s: WrenchStore) => s.doc.get();
    there.setToolbar({ entries: ["open"], labels: "icons-and-text" });
    expect(there.history.canUndo()).toBe(true);
    expect(there.history.undo()).toBe(true);
    for (const s of [form(host), there]) {
      expect(read(s).toolbar).toEqual({ entries: ["save", "open"], labels: "icons" });
    }
    expect(there.history.redo()).toBe(true);
    expect(read(form(host)).toolbar).toEqual({ entries: ["open"], labels: "icons-and-text" });

    there.setTitleCommands(["open"]);
    expect(there.history.undo()).toBe(true);
    expect(read(form(host)).titleCommands).toEqual(["save", "open"]);
    expect(there.history.redo()).toBe(true);
    expect(read(form(host)).titleCommands).toEqual(["open"]);

    there.setPopupItems(popup, ["open"]);
    expect(there.history.undo()).toBe(true);
    expect(read(form(host)).popups[0].items).toEqual(["save", "open"]);
    expect(there.history.redo()).toBe(true);
    expect(read(form(host)).popups[0].items).toEqual(["open"]);

    const added = requiredFixtureValue(
      there.addPopup(),
      "a toolbar, title list or popup edit is this peer's undo step, and redoes requires there.addPopup()",
    );
    expect(there.history.undo()).toBe(true);
    expect(read(form(host)).popups.some((p) => p.id === added)).toBe(false);
    converged(host, peer);
  });

  test("undoing a delete brings the command back into its toolbar, title list and popup", () => {
    const { host, peer } = session();
    referenced(form(host));
    const there = form(peer);
    there.deleteCommands([menu(there, "save").id]);
    expect(form(host).doc.get().toolbar.entries).toEqual(["open"]);
    expect(there.history.undo()).toBe(true);
    for (const s of [form(host), there]) {
      const d = s.doc.get();
      expect(d.commands.map((m) => m.name)).toEqual(["save", "open"]);
      expect(d.toolbar.entries).toEqual(["save", "open"]);
      expect(d.titleCommands).toEqual(["save", "open"]);
      expect(d.popups[0].items).toEqual(["save", "open"]);
    }
    converged(host, peer);
  });

  test("undoing a rename restores the old name in every reference", () => {
    const { host, peer } = session();
    referenced(form(host));
    const there = form(peer);
    there.setCommandProp(menu(there, "save").id, "name", "store");
    expect(form(host).doc.get().toolbar.entries).toEqual(["store", "open"]);
    expect(there.history.undo()).toBe(true);
    for (const s of [form(host), there]) {
      const d = s.doc.get();
      expect(d.toolbar.entries).toEqual(["save", "open"]);
      expect(d.titleCommands).toEqual(["save", "open"]);
      expect(d.popups[0].items).toEqual(["save", "open"]);
    }
    converged(host, peer);
  });

  test("the stored id references never reach the saved YAML", () => {
    const { host, peer } = session();
    referenced(form(host));
    // (Records carry an `id:` key; a stored reference would read `id:cm_…` as a list item.)
    for (const p of [host, peer]) expect(p.serialize()).not.toMatch(/id:(cm|pp)_/);
    expect(host.serialize()).toContain("titleCommands");
  });
});

describe("Records in the shared document (F16 § 3, decision 12)", () => {
  test("a Record's name, fields and rules round-trip through the Y.Doc; a remove drops it", () => {
    const { host } = session();
    const todo = {
      id: "r_todo",
      name: "Todo",
      fields: [
        { name: "text", type: "String" },
        { name: "done", type: "Bool", default: "false" },
      ],
      rules: [{ when: 'text.value.trim() != ""', message: "A todo needs text." }],
    };
    const withRecord: ProjectDoc = { ...host.snapshot(), records: [todo] };
    const ydoc = new Y.Doc();
    writeProject(ydoc, null, withRecord);
    expect(
      requiredFixtureValue(
        readProject(ydoc),
        "a Record's name, fields and rules round-trip through the Y.Doc; a remove drops it requires readProject(ydoc)",
      ).records,
    ).toEqual([todo]);
    // A field edit rewrites only the Record's fields; the order stays.
    const edited: ProjectDoc = {
      ...withRecord,
      records: [
        {
          ...todo,
          fields: [...todo.fields, { name: "due", type: "String or Null", default: "null" }],
        },
      ],
    };
    writeProject(ydoc, withRecord, edited);
    expect(
      requiredFixtureValue(
        readProject(ydoc),
        "a Record's name, fields and rules round-trip through the Y.Doc; a remove drops it requires readProject(ydoc)",
      ).records[0].fields.map((f) => f.name),
    ).toEqual(["text", "done", "due"]);
    writeProject(ydoc, edited, { ...edited, records: [] });
    expect(
      requiredFixtureValue(
        readProject(ydoc),
        "a Record's name, fields and rules round-trip through the Y.Doc; a remove drops it requires readProject(ydoc)",
      ).records,
    ).toEqual([]);
  });
});

describe("Test files in the shared document", () => {
  test("the host's tests reach the peer; added, edited, renamed and removed tests follow", () => {
    const { project, id } = addTest(blankProject());
    const { host, peer, hostSync } = session(project);
    expect(peer.tests.get()).toEqual(project.tests);
    const added = host.addTest();
    expect(peer.tests.get().map((t) => t.id)).toEqual([id, added]);
    peer.setTestCode(id, "// the peer's\n");
    expect(host.tests.get()[0].code).toBe("// the peer's\n");
    expect(hostSync.codeText(id)?.toString()).toBe("// the peer's\n");
    expect(host.renameTest(added, "Checks")).toBeNull();
    expect(peer.tests.get()[1].name).toBe("Checks");
    host.removeTest(added);
    expect(peer.tests.get().map((t) => t.id)).toEqual([id]);
    converged(host, peer);
  });

  test("tests round-trip through the Y.Doc", () => {
    const { project } = addTest(blankProject());
    const ydoc = new Y.Doc();
    writeProject(ydoc, null, project);
    expect(readProject(ydoc)).toEqual(project);
  });
});

describe("Another person's change in the shared document", () => {
  /** The host's window: its project is the user's, and a preview of its
   *  UserControl looks at the code each time it changes. */
  function watched() {
    const { project, id } = addUserControl(blankProject());
    const s = session(project);
    const mine = s.host.serialize();
    const entry: Provenance = {
      saved: mine,
      changedElsewhere: false,
      ownText: null,
      scripts: [],
      unasked: false,
      allowedCode: new Map(),
      agreed: true,
      agreedLibraries: new Set(),
    };
    s.host.onRemote(() => {
      changeFromElsewhere(entry);
    });
    const ran: string[] = [];
    const looks: Promise<void>[] = [];
    const store = form(s.host, id);
    const look = async (code: string) => {
      const run = await readUnasked(
        entry,
        () => s.host.serialize(),
        () =>
          readRunText(
            { text: s.host.serialize(), project: s.host.snapshot(), path: "/Home/dial.wrench" },
            () => Promise.resolve(null),
            () => Promise.resolve(true),
          ),
        (_path, text) => Promise.resolve(entry.agreed || text === mine),
      );
      if (run && hasCode(run, [code])) ran.push(code);
    };
    const stop = effect(() => {
      const { code } = store.doc.get();
      untrack(() => looks.push(look(code)));
    });
    return { ...s, id, store, ran, looks, stop, mine };
  }

  test("a UserControl's code runs in no preview, though its design is open", async () => {
    const { peer, id, store, ran, looks, stop } = watched();
    await Promise.all(looks);
    const own = store.doc.get().code;
    expect(ran).toEqual([own]);
    form(peer, id).setCode(`${own}// theirs\n`);
    expect(store.doc.get().code).toBe(`${own}// theirs\n`);
    await Promise.all(looks);
    expect(ran).toEqual([own]);
    // One that comes while an own edit is looked at.
    store.setCode(own);
    form(peer, id).setCode(`${own}// again\n`);
    await Promise.all(looks);
    expect(ran).not.toContain(`${own}// again\n`);
    stop();
  });

  test("nor when a Code tab gives it to the store before the change is over", async () => {
    const { peer, id, store, ran, looks, stop, hostSync } = watched();
    await Promise.all(looks);
    const own = store.doc.get().code;
    const text = requiredFixtureValue(hostSync.codeText(id), "the control's shared text");
    // As the editor does: its document first, the store from it.
    text.observe(() => {
      store.setCode(text.toString());
    });
    form(peer, id).setCode(`${own}// theirs\n`);
    expect(store.doc.get().code).toBe(`${own}// theirs\n`);
    await Promise.all(looks);
    expect(ran).toEqual([own]);
    stop();
  });

  test("it is said before anything sees the project change", () => {
    const { host, peer } = session();
    const seen: string[] = [];
    host.onRemote(() => seen.push("said"));
    const stop = effect(() => {
      host.project.get();
      seen.push("changed");
    });
    seen.length = 0;
    peer.addModule();
    expect(seen[0]).toBe("said");
    expect(seen).toContain("changed");
    stop();
  });
});
