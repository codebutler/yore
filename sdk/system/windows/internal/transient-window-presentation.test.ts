import { expect, test } from "bun:test";
import { Box } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindDesktopWindowSystem } from "./desktop-window-binding.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { closeWindowPresentation, setDialogDismiss } from "./window-presentation-state.ts";
import { environmentRootHost, type DesktopRootHost } from "./semantic-window-mounts.ts";

function fixture(peer?: DesktopRootHost["presentWindow"]) {
  const host = recordingWindowEnvironment(1024, 720);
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
    const registration = host.system.registration(modal)!;
    let checked = false;
    modal.own(() => {
      checked = true;
      expect(registration.current()).toBe(true);
      expect(modal._presentationAlive()).toBe(false);
      // With no previous window, fallback focus must not project the frame
      // whose body has already been detached by WidgetNode.dispose().
      host.system.focusPrevious();
    });
    expect(() => modal.dispose()).not.toThrow();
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
    const z = (win: typeof modal) => win.authoredGeometry().zIndex!;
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

test("retiring a parent dismisses its exact sheet and removes the dim root", async () => {
  const host = fixture();
  try {
    const parent = await host.mount("Parent");
    const sheet = await host.mounts.mountWindow(
      { app: "dialog", title: "Sheet", sheet: parent, body: new Box() },
      null,
    );
    let dismissed = 0;
    setDialogDismiss(sheet, () => dismissed++);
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
    await expect(
      host.mounts.mountWindow(
        { app: "dialog", title: "Failure", modal: true, body: new Box() },
        null,
      ),
    ).rejects.toBe(error);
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
    await expect(first).rejects.toBe(failure);
    expect(disposed).toBe(1);
    expect(modal.lifecycle).toBe("disposed");
    expect(host.system.inputWindow(parent)).toBe(parent);
  } finally {
    host.dispose();
  }
});
