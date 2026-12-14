import { expect, test } from "bun:test";
import { Window } from "../toolkit.ts";
import { windowSystem } from "./widgets/window.ts";
import { recordingEnvironment } from "../test-environment.ts";
import { attachHostServices } from "./host-services.ts";
import { establishWindowLifetime, windowLifetime } from "./window-lifetime.ts";
import { windowsKeptBy } from "./window-presenter.ts";

function desktop() {
  const host = recordingEnvironment(800, true, { host: null });
  const requests: { window: Window; owner: Window | null; sheet: boolean }[] = [];
  attachHostServices(host.environment, {
    windows: {
      present(window, request) {
        requests.push({ window, owner: request.owner, sheet: request.sheet === true });
        host.environment.mount(window);
        windowSystem(window).setVisibility(true);
      },
    },
  });
  return { ...host, requests };
}

test("an established window survives its caller, including hide and re-show", async () => {
  const host = desktop();
  const caller = new AbortController();
  const own = new AbortController();
  const detail = new Window();
  establishWindowLifetime(detail, own.signal);
  try {
    await detail.show(null, caller.signal, undefined, undefined, host.environment);
    expect(windowsKeptBy(own.signal)).toEqual([detail]);
    expect(windowsKeptBy(caller.signal)).toEqual([]);
    detail.hide();
    caller.abort();
    await detail.show(null, caller.signal, undefined, undefined, host.environment);
    expect(detail.isVisible()).toBe(true);
    expect(detail.lifecycle).toBe("mounted");
    own.abort();
    expect(detail.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});

test("a dialog retains its asking window and uses its established lifetime", async () => {
  const host = desktop();
  const parent = new Window();
  const own = new AbortController();
  const detail = new Window();
  establishWindowLifetime(detail, own.signal);
  try {
    await parent.show(null, undefined, undefined, undefined, host.environment);
    const answer = detail.showDialog(null, parent, host.environment);
    for (let i = 0; i < 20 && !host.requests.some((r) => r.window === detail); i++)
      await Promise.resolve();
    expect(host.requests.find((r) => r.window === detail)).toEqual({
      window: detail,
      owner: parent,
      sheet: true,
    });
    expect(windowsKeptBy(own.signal)).toEqual([detail]);
    let answered = false;
    void answer.then(() => {
      answered = true;
    });
    own.abort();
    await Promise.resolve();
    expect(answered).toBe(false);
    expect(detail.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});

test("ownership cannot change and an aborted lifetime cannot present", () => {
  const host = desktop();
  const own = new AbortController();
  const win = new Window();
  establishWindowLifetime(win, own.signal);
  establishWindowLifetime(win, own.signal);
  expect(windowLifetime(win)).toBe(own.signal);
  expect(() => {
    establishWindowLifetime(win, new AbortController().signal);
  }).toThrow("already");
  own.abort();
  try {
    const present = () => win.show(null, undefined, undefined, undefined, host.environment);
    expect(present).toThrow("ended");
    expect(host.requests).toEqual([]);
    expect(windowsKeptBy(own.signal)).toEqual([]);
  } finally {
    win.dispose();
    host.environment.dispose();
  }
});

test("an ordinary window still ends with the caller that showed it", async () => {
  const host = desktop();
  const caller = new AbortController();
  const win = new Window();
  try {
    await win.show(null, caller.signal, undefined, undefined, host.environment);
    expect(windowsKeptBy(caller.signal)).toEqual([win]);
    expect(() => {
      establishWindowLifetime(win, new AbortController().signal);
    }).toThrow("before showing");
    caller.abort();
    expect(win.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});
