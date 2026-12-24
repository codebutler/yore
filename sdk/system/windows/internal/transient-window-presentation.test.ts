import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box, Button, Input, Menu, Surface, Window } from "../../../gui/toolkit.ts";
import { addForeignMenu, menuIsOpen, openMenu } from "../../../gui/internal/menu-engine.ts";
import { SHEET_DIM_FADE_MS, SHEET_DIM_OPACITY } from "../../../platform/renderer/dialog-layout.ts";
import { attachHostServices } from "../../../gui/internal/host-services.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { shellViewport } from "../../../platform/viewport.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindDesktopWindowSystem } from "./desktop-window-binding.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { closeWindowPresentation, topSheet } from "./window-presentation-state.ts";
import { setWindowHistory } from "./window-policy-state.ts";
import { environmentRootHost, type DesktopRootHost } from "./semantic-window-mounts.ts";

function fixture(
  peer?: DesktopRootHost["presentWindow"],
  options: { ownHost?: boolean; motion?: boolean } = {},
) {
  const host = recordingWindowEnvironment(1024, 720, {
    ...(options.ownHost ? { host: null } : {}),
    ...(options.motion ? { reducedMotion: false } : {}),
  });
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const unbind = bindDesktopWindowSystem(system);
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: { ...environmentRootHost(host.environment), presentWindow: peer },
  });
  const mount = (title: string) =>
    mounts.mountWindow({ app: "probe", title, width: 300, height: 200, body: new Box() }, null);
  return {
    ...host,
    system,
    mounts,
    mount,
    dispose() {
      mounts.dispose();
      system.dispose();
      unbind();
      host.environment.dispose();
    },
  };
}

test("modal disposal retires focus admission before its body cleanup restores focus", async () => {
  const host = fixture();
  try {
    const modal = await host.mounts.mountWindow(
      { app: "dialog", title: "Login", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    const registration = requireFixture(
      host.system.registration(modal),
      "transient-window-presentation.test.ts:54: expected host.system.registration(modal)",
    );
    let checked = false;
    modal.own(() => {
      checked = true;
      expect(registration.current()).toBe(true);
      expect(modal._presentationAlive()).toBe(false);
      // With no previous window, fallback focus must not project the frame
      // whose body has already been detached by WidgetNode.dispose().
      host.system.focusPrevious();
    });
    expect(() => {
      modal.dispose();
    }).not.toThrow();
    expect(checked).toBe(true);
    expect(host.system.windows()).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("sheets restrict their parent, nested modals restrict the desktop, and dismissal restores admission", async () => {
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    const other = await host.mount("Other");
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 100, body: new Box() },
      null,
    );
    expect(host.system.modalityState()).toEqual({
      modalOpen: false,
      sheetOpen: true,
      modalPolicyCount: 0,
      sheetPolicyCount: 1,
    });
    expect(host.system.inputWindow(parent)).toBe(sheet);
    expect(host.system.inputWindow(other)).toBe(other);
    parent.applyFrameState({ minimized: true });
    expect(sheet.frameState()).toMatchObject({ minimized: true, visible: false });
    parent.applyFrameState({ minimized: false });
    expect(sheet.frameState()).toMatchObject({ minimized: false, visible: true });
    const modal = await host.mounts.mountWindow(
      { app: "dialog", title: "Modal", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    expect(host.system.modalityState()).toEqual({
      modalOpen: true,
      sheetOpen: true,
      modalPolicyCount: 1,
      sheetPolicyCount: 1,
    });
    expect(host.system.inputWindow(parent)).toBe(modal);
    expect(host.system.inputWindow(other)).toBe(modal);
    expect(host.system.inputWindow(sheet)).toBe(modal);
    await closeWindowPresentation(modal);
    expect(modal.lifecycle).toBe("disposed");
    expect(host.system.modalityState().modalOpen).toBe(false);
    expect(host.system.inputWindow(parent)).toBe(sheet);
    await closeWindowPresentation(sheet);
    expect(sheet.lifecycle).toBe("disposed");
    expect(host.system.modalityState().sheetOpen).toBe(false);
    expect(host.system.inputWindow(parent)).toBe(parent);
    expect(host.environment.mountedRoots).toBe(2);
  } finally {
    host.dispose();
  }
});

test("a screen modal and its nested sheets keep ordered semantic z slots through activation and disposal", async () => {
  const host = fixture();
  try {
    const ordinary = await host.mount("Ordinary");
    const modal = await host.mounts.mountWindow(
      { app: "dialog", title: "Modal", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: modal, width: 180, height: 90, body: new Box() },
      null,
    );
    const nested = await host.mounts.mountWindow(
      { app: "dialog", title: "Nested", sheet, width: 160, height: 80, body: new Box() },
      null,
    );
    const z = (win: typeof modal) =>
      requireFixture(
        win.authoredGeometry().zIndex,
        "transient-window-presentation.test.ts:136: expected win.authoredGeometry().zIndex",
      );
    expect(z(sheet)).toBe(z(modal) + 2);
    expect(z(nested)).toBe(z(sheet) + 2);
    expect(host.system.inputWindow(ordinary)).toBe(nested);

    host.system.bringToFront(modal);
    expect(z(sheet)).toBe(z(modal) + 2);
    expect(z(nested)).toBe(z(sheet) + 2);

    await closeWindowPresentation(nested);
    expect(host.system.inputWindow(ordinary)).toBe(sheet);
    await closeWindowPresentation(sheet);
    expect(host.system.inputWindow(ordinary)).toBe(modal);
    await closeWindowPresentation(modal);
    expect(host.system.inputWindow(ordinary)).toBe(ordinary);
    expect(host.system.modalityState()).toEqual({
      modalOpen: false,
      sheetOpen: false,
      modalPolicyCount: 0,
      sheetPolicyCount: 0,
    });
  } finally {
    host.dispose();
  }
});

test("a sheet's retained dim fades in as it opens and out before it goes", async () => {
  const host = fixture(undefined, { motion: true });
  try {
    const parent = await host.mount("Parent");
    const roots: unknown[] = [];
    const mount = host.environment.mount.bind(host.environment);
    host.environment.mount = (root, options) => {
      roots.push(root);
      return mount(root, options);
    };
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, body: new Box() },
      null,
    );
    const dim = requireFixture(
      roots.find((root): root is Surface => root instanceof Surface),
      "transient-window-presentation.test.ts: expected the sheet's dim Surface",
    );
    // A declared opacity motion the renderer runs, from clear to the dim.
    host.scheduler.advance(16);
    expect(dim.state.paint.opacity).toBe(SHEET_DIM_OPACITY);
    expect(dim.state.paint.motion?.properties).toContain("opacity");
    expect(dim.state.paint.motion?.durationMs).toBe(SHEET_DIM_FADE_MS);
    // Dismissing fades it out first; the dim stays up until the fade is done.
    const closing = closeWindowPresentation(sheet);
    await Promise.resolve();
    host.scheduler.advance(16);
    expect(dim.state.paint.opacity).toBe(0);
    expect(dim.lifecycle).not.toBe("disposed");
    host.scheduler.advance(SHEET_DIM_FADE_MS + 500);
    await closing;
    expect(sheet.lifecycle).toBe("disposed");
  } finally {
    host.dispose();
  }
});

test("retiring a parent dismisses its exact sheet and removes the dim root", async () => {
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, body: new Box() },
      null,
    );
    let dismissed = 0;
    sheet.onCloseRequest(() => dismissed++);
    parent.dispose();
    expect(dismissed).toBe(1);
    expect(sheet.lifecycle).toBe("disposed");
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.system.windows()).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("a failed presentation releases admission and the mounted window exactly once", async () => {
  const error = new Error("appear failed");
  let disposed = 0;
  const host = fixture(() => ({
    backdrop() {},
    appear() {
      throw error;
    },
    dismiss: () => true,
    dispose() {
      disposed++;
    },
  }));
  try {
    const parent = await host.mount("Parent");
    {
      expect(
        host.mounts.mountWindow(
          { app: "dialog", title: "Failure", modal: true, body: new Box() },
          null,
        ),
      ).rejects.toBe(error);
      await Promise.resolve();
    }
    expect(disposed).toBe(1);
    expect(host.system.inputWindow(parent)).toBe(parent);
    expect(host.environment.mountedRoots).toBe(1);
    expect(host.system.windows()).toEqual([parent]);
  } finally {
    host.dispose();
  }
});

test("dismissal awaits the host effect and a second close cannot dispose its replacement", async () => {
  let finish!: (value: boolean) => void;
  let disposed = 0;
  const host = fixture(() => ({
    backdrop() {},
    appear() {},
    dismiss(hide) {
      hide();
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    dispose() {
      disposed++;
    },
  }));
  try {
    const modal = await host.mounts.mountWindow(
      { app: "dialog", title: "Wait", modal: true, body: new Box() },
      null,
    );
    const closing = closeWindowPresentation(modal);
    expect(modal.lifecycle).toBe("mounted");
    expect(disposed).toBe(0);
    await Promise.resolve();
    finish(true);
    await closing;
    expect(modal.lifecycle).toBe("disposed");
    expect(disposed).toBe(1);
    await closeWindowPresentation(modal);
    expect(disposed).toBe(1);
  } finally {
    host.dispose();
  }
});

test("group docking uses semantic geometry and shared border coverage", async () => {
  const { reflowCluster } = await import("./cluster.ts");
  const { windowFrameNode } = await import("../../../gui/internal/window-frame/frame-node.ts");
  const host = fixture();
  try {
    const lead = await host.mounts.mountWindow(
      {
        app: "probe",
        title: "Lead",
        group: "probe",
        groupLead: true,
        width: 300,
        height: 200,
        body: new Box(),
      },
      null,
    );
    const child = await host.mounts.mountWindow(
      {
        app: "probe",
        title: "Tools",
        group: "probe",
        dockTo: "Lead",
        dockSide: "bottom",
        width: 300,
        height: 100,
        body: new Box(),
      },
      null,
    );
    reflowCluster("probe");
    expect(child.frame().left).toBe(lead.frame().left);
    expect(child.frame().top).toBe(lead.frame().top + lead.frame().height);
    expect(windowFrameNode(child).state.paint.borderTop?.width).toBe(0);
    lead.setGeometry({ left: 200, top: 150 });
    reflowCluster("probe");
    expect(child.frame()).toMatchObject({ left: 200, top: 350 });
    expect(host.system.members(lead)).toEqual([lead, child]);
    child.appearance({ detached: true }).setGeometry({ left: 600, top: 100 });
    reflowCluster("probe");
    expect(child.frame()).toMatchObject({ left: 600, top: 100 });
    expect(windowFrameNode(child).state.paint.borderTop?.width).not.toBe(0);
    child.appearance({ detached: false });
    reflowCluster("probe");
    expect(child.frame()).toMatchObject({ left: 200, top: 350 });

    lead.dispose();
    child.dispose();
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    host.dispose();
  }
});

test("dismissal failure preserves its identity while retiring the failed window and input owner", async () => {
  const failure = new Error("effect failed");
  let disposed = 0;
  const host = fixture(() => ({
    backdrop() {},
    appear() {},
    dismiss() {
      throw failure;
    },
    dispose() {
      disposed++;
    },
  }));
  try {
    const parent = await host.mount("Parent");
    const modal = await host.mounts.mountWindow(
      { app: "dialog", title: "Failure", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    const first = closeWindowPresentation(modal);
    expect(closeWindowPresentation(modal)).toBe(first);
    {
      expect(first).rejects.toBe(failure);
      await Promise.resolve();
    }
    expect(disposed).toBe(1);
    expect(modal.lifecycle).toBe("disposed");
    expect(host.system.inputWindow(parent)).toBe(parent);
  } finally {
    host.dispose();
  }
});

const escape = (kind: "down" | "up"): KeyInput => ({
  kind,
  key: "Escape",
  code: "Escape",
  keyCode: 27,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

function withViewport(width: number, height: number): () => void {
  return shellViewport.install({
    read: () => ({ width, height }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
}

test("Escape routes through the kernel close-box fallback for both screen modals and sheets", async () => {
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    const modal = await host.mounts.mountWindow(
      { app: "dialog", title: "Modal", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    let modalClosed = 0;
    modal.onCloseRequest(() => {
      modalClosed++;
    });
    const modalFrameId = frameSystem(modal).frameId();
    const modalInputs = requireFixture(
      host.renderer.mounts.find((mount) => mount.root.id === modalFrameId),
      "expected modal mount",
    ).inputs;
    modalInputs.key(escape("down"));
    modalInputs.key(escape("up"));
    expect(modalClosed).toBe(1);
    await closeWindowPresentation(modal);

    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 100, body: new Box() },
      null,
    );
    let sheetClosed = 0;
    sheet.onCloseRequest(() => {
      sheetClosed++;
    });
    const sheetFrameId = frameSystem(sheet).frameId();
    const sheetInputs = requireFixture(
      host.renderer.mounts.find((mount) => mount.root.id === sheetFrameId),
      "expected sheet mount",
    ).inputs;
    sheetInputs.key(escape("down"));
    sheetInputs.key(escape("up"));
    expect(sheetClosed).toBe(1);
    await closeWindowPresentation(sheet);
  } finally {
    host.dispose();
  }
});

test("replacement slots: a second screen modal or sheet on the same parent replaces the first", async () => {
  const host = fixture();
  try {
    const firstModal = await host.mounts.mountWindow(
      { app: "dialog", title: "First", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    let firstModalDismissed = 0;
    firstModal.onCloseRequest(() => {
      firstModalDismissed++;
      void closeWindowPresentation(firstModal);
    });
    const secondModal = await host.mounts.mountWindow(
      { app: "dialog", title: "Second", modal: true, width: 200, height: 100, body: new Box() },
      null,
    );
    expect(firstModalDismissed).toBe(1);
    await closeWindowPresentation(secondModal);

    const parent = await host.mount("Parent");
    const firstSheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet 1", sheet: parent, width: 180, height: 100, body: new Box() },
      null,
    );
    let firstSheetDismissed = 0;
    firstSheet.onCloseRequest(() => {
      firstSheetDismissed++;
      void closeWindowPresentation(firstSheet);
    });
    // One that must not take its place goes on it.
    expect(topSheet(parent)).toBe(firstSheet);
    expect(topSheet(firstSheet)).toBe(firstSheet);
    const secondSheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet 2", sheet: parent, width: 180, height: 100, body: new Box() },
      null,
    );
    expect(firstSheetDismissed).toBe(1);
    expect(topSheet(parent)).toBe(secondSheet);
    await closeWindowPresentation(secondSheet);
    expect(topSheet(parent)).toBe(parent);
  } finally {
    host.dispose();
  }
});

test("closing a modal or sheet gives focus back to the widget that held it", async () => {
  const host = fixture();
  try {
    const field = new Input();
    const parent = await host.mounts.mountWindow(
      { app: "probe", title: "Parent", width: 300, height: 200, body: new Box().child(field) },
      null,
    );
    const frameId = frameSystem(parent).frameId();
    const inputs = requireFixture(
      host.renderer.mounts.find((mount) => mount.root.id === frameId),
      "transient-window-presentation.test.ts:396: expected host.renderer.mounts.find((mount) => mount.root.id === frameId)",
    ).inputs;
    inputs.observeFocus({ id: field.id, focused: true });
    for (const manifest of [{ modal: true }, { sheet: parent }]) {
      const transient = await host.mounts.mountWindow(
        { app: "dialog", title: "Ask", width: 180, height: 100, body: new Box(), ...manifest },
        null,
      );
      // The transient takes focus away (a dialog focuses its own field).
      inputs.observeFocus({ id: field.id, focused: false });
      const before = host.renderer.focusRequests.length;
      await closeWindowPresentation(transient);
      expect(host.renderer.focusRequests.slice(before).map((request) => request.id)).toContain(
        field.id,
      );
      inputs.observeFocus({ id: field.id, focused: true });
    }
  } finally {
    host.dispose();
  }
});

test("a closing modal or sheet gives the keys and focus back as it starts to leave", async () => {
  // Typing straight after Cancel or Escape must reach the window underneath,
  // not wait for the departure animation (which runs for a while under
  // software GL). Both hosts: one hides before its animation, one after.
  for (const hideFirst of [true, false]) {
    let finish!: () => void;
    const host = fixture(() => ({
      backdrop() {},
      appear() {},
      async dismiss(hide) {
        const receipt = hideFirst ? hide() : null;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        const late = hideFirst ? receipt : hide();
        return !!late?.current() && !late.visible;
      },
      dispose() {},
    }));
    try {
      const field = new Input();
      const other = new Input();
      let entered = 0;
      const accept = new Button("Accept").defaultButton(true).onClick(() => entered++);
      const parent = await host.mounts.mountWindow(
        {
          app: "probe",
          title: "Parent",
          width: 300,
          height: 200,
          body: new Box().child(field).child(other).child(accept),
        },
        null,
      );
      const frameId = frameSystem(parent).frameId();
      const inputs = requireFixture(
        host.renderer.mounts.find((mount) => mount.root.id === frameId),
        "transient-window-presentation.test.ts:450: expected host.renderer.mounts.find((mount) => mount.root.id === frameId)",
      ).inputs;
      for (const manifest of [{ modal: true }, { sheet: parent }]) {
        inputs.observeFocus({ id: other.id, focused: false });
        inputs.observeFocus({ id: field.id, focused: true });
        const transient = await host.mounts.mountWindow(
          { app: "dialog", title: "Ask", width: 180, height: 100, body: new Box(), ...manifest },
          null,
        );
        inputs.observeFocus({ id: field.id, focused: false });
        expect(host.system.inputWindow(parent)).toBe(transient);
        const before = host.renderer.focusRequests.length;
        const closing = closeWindowPresentation(transient);
        await Promise.resolve();
        // Still animating out, and already the parent's keys and focus.
        expect(transient.lifecycle).toBe("mounted");
        expect(host.system.inputWindow(parent)).toBe(parent);
        expect(host.renderer.focusRequests.slice(before).map((request) => request.id)).toContain(
          field.id,
        );
        inputs.observeFocus({ id: field.id, focused: true });
        const beforeEnter = entered;
        for (const kind of ["down", "up"] as const)
          inputs.key({
            kind,
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            location: 0,
            repeat: false,
            shift: false,
            ctrl: false,
            alt: false,
            meta: false,
            inText: true,
            composing: false,
            preventDefault() {},
            consume() {},
          });
        expect(entered).toBe(beforeEnter + 1);
        // A click on another field during the animation is not undone when
        // the departure ends: the focus is not moved a second time.
        inputs.observeFocus({ id: field.id, focused: false });
        inputs.observeFocus({ id: other.id, focused: true });
        const settled = host.renderer.focusRequests.length;
        finish();
        await closing;
        expect(transient.lifecycle).toBe("disposed");
        expect(host.renderer.focusRequests.slice(settled)).toEqual([]);
        expect(host.system.inputWindow(parent)).toBe(parent);
      }
    } finally {
      host.dispose();
    }
  }
});

test("a dialog that opens closes the open menus, which have every key", async () => {
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    for (const manifest of [{ modal: true }, { sheet: parent }]) {
      openMenu({ x: 10, y: 10, items: new Menu().add(new Menu("Cut")) }, host.environment);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(menuIsOpen(host.environment)).toBe(true);
      // An app in a worker draws its menu itself.
      let foreign = 0;
      const release = addForeignMenu(host.environment, () => foreign++);
      const dialog = await host.mounts.mountWindow(
        { app: "dialog", title: "Ask", width: 180, height: 100, body: new Box(), ...manifest },
        null,
      );
      expect(menuIsOpen(host.environment)).toBe(false);
      expect(foreign).toBe(1);
      release();
      // The dialog's own menus open as ever.
      openMenu({ x: 10, y: 10, items: new Menu().add(new Menu("Paste")) }, host.environment);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(menuIsOpen(host.environment)).toBe(true);
      await closeWindowPresentation(dialog);
    }
  } finally {
    host.dispose();
  }
});

test("a departing transient refuses input while its parent remains admitted", async () => {
  for (const manifest of [{ modal: true }, { sheet: true }]) {
    let finish!: () => void;
    const inputBlocked: boolean[] = [];
    const host = fixture(() => ({
      backdrop() {},
      appear() {},
      setInputBlocked(blocked) {
        inputBlocked.push(blocked);
      },
      async dismiss(hide) {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        const receipt = hide();
        return !!receipt?.current() && !receipt.visible;
      },
      dispose() {},
    }));
    try {
      const parent = await host.mount("Parent");
      const transient = await host.mounts.mountWindow(
        {
          app: "dialog",
          title: "Ask",
          width: 180,
          height: 100,
          body: new Box(),
          ...(manifest.sheet ? { sheet: parent } : { modal: true }),
        },
        null,
      );
      const closing = closeWindowPresentation(transient);
      await Promise.resolve();
      expect(transient.lifecycle).toBe("mounted");
      expect(host.system.acceptsWindowInput(transient)).toBe(false);
      expect(host.system.acceptsWindowInput(parent)).toBe(true);
      expect(inputBlocked).toEqual([true]);
      finish();
      await closing;
    } finally {
      host.dispose();
    }
  }
});

test("a suspended input release is inert after the window system is disposed", async () => {
  const host = fixture();
  const win = await host.mount("Parent");
  const release = host.system.suspendTransientInput(win);
  host.dispose();
  const revision = host.system.presentationRevision;
  release();
  expect(host.system.presentationRevision).toBe(revision);
});

test("a superseded dismissal gives the sheet back the keys and its focus", async () => {
  let refuse = true;
  const inputBlocked: boolean[] = [];
  const host = fixture(() => ({
    backdrop() {},
    appear() {},
    setInputBlocked(blocked) {
      inputBlocked.push(blocked);
    },
    dismiss(hide) {
      if (refuse) return false;
      const receipt = hide();
      return !!receipt?.current() && !receipt.visible;
    },
    dispose() {},
  }));
  try {
    const field = new Input();
    const parent = await host.mounts.mountWindow(
      { app: "probe", title: "Parent", width: 300, height: 200, body: new Box().child(field) },
      null,
    );
    const answer = new Input();
    const sheet = await host.mounts.mountWindow(
      {
        app: "dialog",
        title: "Ask",
        width: 180,
        height: 100,
        body: new Box().child(answer),
        sheet: parent,
      },
      null,
    );
    const sheetInputs = requireFixture(
      host.renderer.mounts.find((mount) => mount.root.id === frameSystem(sheet).frameId()),
      "transient-window-presentation.test.ts:577: expected host.renderer.mounts.find( (mount) => mount.root.id === frameSystem(sheet).frameId(), )",
    ).inputs;
    sheetInputs.observeFocus({ id: answer.id, focused: true });
    const before = host.renderer.focusRequests.length;
    {
      expect(closeWindowPresentation(sheet)).rejects.toThrow("superseded");
      await Promise.resolve();
    }
    expect(sheet.lifecycle).toBe("mounted");
    expect(inputBlocked).toEqual([true, false]);
    expect(host.system.acceptsWindowInput(sheet)).toBe(true);
    expect(host.system.inputWindow(parent)).toBe(sheet);
    expect(host.renderer.focusRequests.slice(before).map((request) => request.id)).toContain(
      answer.id,
    );
    refuse = false;
    await closeWindowPresentation(sheet);
    expect(sheet.lifecycle).toBe("disposed");
    expect(host.system.inputWindow(parent)).toBe(parent);
  } finally {
    host.dispose();
  }
});

test("a sheet that does not fit moves its parent, which slides back when the sheet closes", async () => {
  const stopViewport = withViewport(1024, 720);
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    parent.setGeometry({ left: 100, top: 600 });
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 150, body: new Box() },
      null,
    );
    for (let i = 0; i < 20; i++) host.scheduler.advance(16);
    const moved = parent.frame();
    expect(moved.left).toBe(100);
    expect(moved.top).toBeLessThan(600);
    // The sheet hangs centred from the parent's titlebar.
    expect(sheet.frame().left).toBe(Math.round(100 + 300 / 2 - 180 / 2));
    expect(sheet.frame().top + 150).toBeLessThanOrEqual(720);
    const closing = closeWindowPresentation(sheet);
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      host.scheduler.advance(16);
    }
    await closing;
    expect(parent.frame()).toMatchObject({ left: 100, top: 600 });
  } finally {
    host.dispose();
    stopViewport();
  }
});

test("a sheet on paper stays where it is as the paper's titlebar comes and goes", async () => {
  const host = fixture();
  try {
    const paper = await host.mounts.mountWindow(
      { app: "notes", title: "Note", paper: true, width: 300, height: 200, body: new Box() },
      null,
    );
    paper.setGeometry({ left: 100, top: 300 });
    await host.mount("Other");
    expect(paper.isActive()).toBe(false);
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: paper, width: 180, height: 100, body: new Box() },
      null,
    );
    // The note gets its titlebar, which grows up out of it (as Stickies does).
    for (const [active, top] of [
      [false, 300],
      [true, 286],
      [false, 300],
    ] as const) {
      frameSystem(paper).applyFrameState({ active });
      paper.setGeometry({ top });
      host.scheduler.advance(16);
      expect(sheet.frame().top).toBe(300);
    }
  } finally {
    host.dispose();
  }
});

test("paper that moved for its sheet goes home though its titlebar has come since", async () => {
  const stopViewport = withViewport(1024, 720);
  const host = fixture();
  try {
    const paper = await host.mounts.mountWindow(
      { app: "notes", title: "Note", paper: true, width: 300, height: 100, body: new Box() },
      null,
    );
    frameSystem(paper).applyFrameState({ active: false });
    paper.setGeometry({ left: 100, top: 600 });
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: paper, width: 180, height: 150, body: new Box() },
      null,
    );
    frameSystem(paper).applyFrameState({ active: false });
    for (let i = 0; i < 20; i++) host.scheduler.advance(16);
    const moved = paper.frame().top;
    expect(moved).toBeLessThan(600);
    frameSystem(paper).applyFrameState({ active: true });
    paper.setGeometry({ top: moved - 14 });
    host.scheduler.advance(16);
    const closing = closeWindowPresentation(sheet);
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      host.scheduler.advance(16);
    }
    await closing;
    expect(paper.frame()).toMatchObject({ left: 100, top: paper.isActive() ? 586 : 600 });
  } finally {
    host.dispose();
    stopViewport();
  }
});

test("a parent the user moved while its sheet was open stays where they put it", async () => {
  const stopViewport = withViewport(1024, 720);
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    parent.setGeometry({ left: 100, top: 600 });
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 150, body: new Box() },
      null,
    );
    for (let i = 0; i < 20; i++) host.scheduler.advance(16);
    const frameId = frameSystem(parent).frameId();
    const tree = requireFixture(
      host.renderer.mounts.find((mount) => mount.root.id === frameId),
      "transient-window-presentation.test.ts:641: expected host.renderer.mounts.find((mount) => mount.root.id === frameId)",
    );
    host.renderer.emit(
      {
        type: "window-frame",
        id: frameId,
        event: { type: "drag-start", gesture: { pointer: { x: 0, y: 0 }, frame: parent.frame() } },
      },
      tree,
    );
    parent.setGeometry({ left: 40, top: 50 });
    host.scheduler.advance(16);
    // The sheet follows the drag.
    expect(sheet.frame().top).toBeGreaterThan(50);
    expect(sheet.frame().top).toBeLessThan(100);
    await closeWindowPresentation(sheet);
    expect(parent.frame()).toMatchObject({ left: 40, top: 50 });
  } finally {
    host.dispose();
    stopViewport();
  }
});

test("a sheet that shrinks after it moved its parent still takes the parent home", async () => {
  const stopViewport = withViewport(1024, 720);
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    parent.setGeometry({ left: 100, top: 450 });
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 300, body: new Box() },
      null,
    );
    for (let i = 0; i < 20; i++) host.scheduler.advance(16);
    expect(parent.frame().top).toBeLessThan(450);
    sheet.setGeometry({ height: 40 });
    for (let i = 0; i < 5; i++) host.scheduler.advance(16);
    const closing = closeWindowPresentation(sheet);
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      host.scheduler.advance(16);
    }
    await closing;
    expect(parent.frame()).toMatchObject({ left: 100, top: 450 });
  } finally {
    host.dispose();
    stopViewport();
  }
});

test("an idle sheet writes no geometry and moves no backdrop frame after frame", async () => {
  let backdrops = 0;
  const host = fixture(() => ({
    backdrop() {
      backdrops++;
    },
    appear(motion) {
      if (motion) void motion.slide();
    },
    dismiss: (hide) => {
      const receipt = hide();
      return !!receipt?.current() && !receipt.visible;
    },
    dispose() {},
  }));
  try {
    const parent = await host.mount("Parent");
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 100, body: new Box() },
      null,
    );
    for (let i = 0; i < 5; i++) host.scheduler.advance(16);
    let writes = 0;
    const command = host.renderer.command.bind(host.renderer);
    host.renderer.command = (tree, value) => {
      if (value.type === "window-frame" && value.command.type === "set-geometry") writes++;
      return command(tree, value);
    };
    const settled = backdrops;
    for (let i = 0; i < 30; i++) host.scheduler.advance(16);
    expect(writes).toBe(0);
    expect(backdrops).toBe(settled);
    await closeWindowPresentation(sheet);
  } finally {
    host.dispose();
  }
});

test("with reduced motion the parent moves out of the way without a slide", async () => {
  const stopViewport = withViewport(1024, 720);
  // The recording host prefers reduced motion.
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    parent.setGeometry({ left: 100, top: 600 });
    await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 150, body: new Box() },
      null,
    );
    // No frame has run, yet the parent is already where the pair fits.
    expect(parent.frame().top).toBeLessThan(600);
  } finally {
    host.dispose();
    stopViewport();
  }
});

test("a sheet built to mount minimized arrives un-minimized, so it is measured where it shows", async () => {
  // What the sheet was as its arrival began: a minimized frame has no box,
  // so it would be centred on its parent's midpoint and jump once restored.
  let atAppear: { minimized: boolean; visible: boolean } | null = null;
  const host = fixture((win) => ({
    backdrop() {},
    appear() {
      const { minimized, visible } = frameSystem(win).frameState();
      atAppear = { minimized, visible };
    },
    dismiss(hide) {
      hide();
      return Promise.resolve(true);
    },
    dispose() {},
  }));
  try {
    const parent = await host.mount("Parent");
    // A program's form is built to mount minimized, so a normal show can
    // place it before revealing it.
    const built = new Window({ frame: { name: "Sheet", minimized: true } }).child(new Box());
    await host.mounts.mountExistingWindow(
      built,
      { app: "dialog", title: "Sheet", sheet: parent, width: 180, height: 100 },
      null,
    );
    expect(atAppear).toEqual({ minimized: false, visible: true });
  } finally {
    host.dispose();
  }
});

test("a program's sheet has the Edit commands and History; a system dialog has none", async () => {
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    const sheet = await host.mounts.mountWindow(
      { app: "probe", title: "Sheet", sheet: parent, width: 180, height: 100, body: new Box() },
      null,
    );
    expect(sheet.command("edit.undo")).not.toBeNull();
    expect(sheet.command("edit.copy")).not.toBeNull();
    // No Window commands: a sheet is part of its parent's window.
    expect(sheet.command("window.minimize")).toBeNull();
    // History comes with a labeled history.
    expect(sheet.command("edit.history")).toBeNull();
    setWindowHistory(sheet, {
      canUndo: () => false,
      undo() {},
      canRedo: () => false,
      redo() {},
      timeline: () => ({ steps: [], position: 0, enabled: true, reset: null, dropped: 0 }) as never,
    });
    expect(sheet.command("edit.history")?.getLabel()).toBe("History");
    setWindowHistory(sheet, null);
    expect(sheet.command("edit.history")).toBeNull();
    const alert = await host.mounts.mountWindow(
      { app: "dialog", title: "Alert", sheet: parent, dialog: "alert", body: new Box() },
      null,
    );
    expect(alert.command("edit.undo")).toBeNull();
  } finally {
    host.dispose();
  }
});

test("a program's form leaving as a sheet still shows to its host until it has gone", async () => {
  // A Form says it is closed from close() on (Form.isClosed), while its
  // window is still leaving through its presentation. The DOM host decides
  // on the departure's genie with `win.isVisible()` (`visibleCurrent`), which
  // must answer from the frame: still showing until the window has gone.
  // Porthole's Connect sheet dismissed without its genie when it did not.
  const atDismiss: Array<{ visible: boolean; closed: boolean }> = [];
  const host = fixture(
    (win) => {
      return {
        backdrop() {},
        appear() {},
        dismiss(hide) {
          atDismiss.push({ visible: win.isVisible(), closed: win.isClosed() });
          const receipt = hide();
          return Promise.resolve(!!receipt?.current() && !receipt.visible);
        },
        dispose() {},
      };
    },
    { ownHost: true },
  );
  try {
    attachHostServices(host.environment, {
      windows: {
        present: (win, shown) =>
          host.mounts.mountExistingWindow(
            win,
            {
              app: "probe",
              title: win.name(),
              width: 180,
              height: 100,
              ...(shown.sheet && shown.owner ? { sheet: shown.owner } : {}),
            },
            null,
          ),
        close: (win) => void closeWindowPresentation(win),
      },
    });
    const parent = await host.mount("Parent");
    const form = new Window({ frame: { name: "Connect" } }).child(new Box());
    const answer = form.showDialog(null, parent, host.environment);
    await frameSystem(form).presented();
    expect(form.isVisible()).toBe(true);
    await form.close("ok");
    expect(await answer).toBe("ok");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(atDismiss).toEqual([{ visible: true, closed: true }]);
    expect(form.lifecycle).toBe("disposed");
  } finally {
    host.dispose();
  }
});
