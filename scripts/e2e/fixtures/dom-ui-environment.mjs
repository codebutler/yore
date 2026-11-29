/** @import {OutsidePressSample} from "../../../sdk/gui/toolkit.ts" */
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";
import {
  Box,
  Button,
  Surface,
  Window,
  Menu,
  Style,
  accentColor,
} from "../../../sdk/gui/toolkit.ts";
import { rootMechanicsSheet } from "../../../sdk/platform/renderer/dom/base-styles.ts";
import { accentId, setAccent } from "../../../sdk/system/appearance/internal/accent-prefs.ts";
import { openMenu } from "../../../sdk/gui/menu.ts";

export async function runDomOwnedWindowBaseContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:180px;height:100px";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  let recipeLessEnvironment;
  let recipeLessHost;
  let originalDocumentSheets;
  const root = new Window({ frame: { name: "Direct base", noTitlebar: true } }).child(
    new Button("Direct button").hover(new Style().background(accentColor(0.3))),
  );
  environment.mount(root);
  try {
    await root.whenReady();
    const outer = host.querySelector(".yore-window-body");
    const firstRoot = outer?.shadowRoot;
    if (!firstRoot) throw new Error("direct WindowBody shadow root is missing");
    const liveRules = rootMechanicsSheet();
    if (
      firstRoot.adoptedStyleSheets.length !== 4 ||
      !firstRoot.adoptedStyleSheets.includes(liveRules)
    )
      throw new Error("direct Window did not receive the universal layered base");

    // Window is now its own WindowBody; the former replaceable .body contract is retired.
    class RecipeLessBox extends Box {
      snapshot() {
        const snapshot = super.snapshot();
        const paint = { ...snapshot.state.paint };
        delete paint.recipe;
        return { ...snapshot, state: { ...snapshot.state, paint } };
      }
    }
    recipeLessHost = document.createElement("div");
    document.body.append(recipeLessHost);
    recipeLessEnvironment = createDomUiEnvironment(recipeLessHost);
    const recipeLess = new RecipeLessBox().flexRow();
    recipeLessEnvironment.mount(recipeLess);
    const recipeLessElement = [...recipeLessHost.children].find(
      (child) => child.tagName !== "STYLE",
    );
    if (!(recipeLessElement instanceof HTMLElement)) throw new Error("Recipe-less box is missing");
    const visibleDisplay = getComputedStyle(recipeLessElement).display;
    originalDocumentSheets = [...document.adoptedStyleSheets];
    document.adoptedStyleSheets = originalDocumentSheets.filter((sheet) => sheet !== liveRules);
    recipeLess.hidden();
    await Promise.resolve();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const recipeLessHidden =
      !recipeLessElement.hasAttribute("data-yore-recipe") &&
      recipeLessElement.style.display === "flex" &&
      visibleDisplay === "flex" &&
      recipeLessElement.hidden &&
      getComputedStyle(recipeLessElement).display === "none";
    return { sheets: 4, liveRules: true, recipeLessHidden };
  } finally {
    if (originalDocumentSheets) document.adoptedStyleSheets = originalDocumentSheets;
    recipeLessEnvironment?.dispose();
    recipeLessHost?.remove();
    environment.dispose();
    host.remove();
  }
}

/** Native browser contract; callable by the E2E runner or agent-browser. */
export async function runDomUiEnvironmentContract() {
  /** @type {string[]} */
  const checks = [];
  /** @param {boolean} condition @param {string} name */
  const check = (condition, name) => {
    if (!condition) throw new Error(`DOM environment: ${name}`);
    checks.push(name);
  };
  const targets = [180, 260].map((width, index) => {
    const target = document.createElement("div");
    target.style.cssText = `position:fixed;left:${String(20 + index * 300)}px;top:40px;width:${String(width)}px;height:120px;z-index:200000`;
    document.body.append(target);
    return target;
  });
  const [a, b] = targets.map((target) => createDomUiEnvironment(target));
  const oldAccent = accentId();
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  /** @param {()=>boolean} condition */
  const until = async (condition) => {
    const deadline = performance.now() + 3000;
    while (!condition()) {
      if (performance.now() > deadline) throw new Error("DOM environment condition did not settle");
      await nextFrame();
    }
  };
  try {
    const first = new Button("First"),
      second = new Button("Second");
    const root = new Box().child(first),
      other = new Box().child(second);
    const mounted = a.mount(root);
    b.mount(other);
    await Promise.all([
      root.whenReady(),
      other.whenReady(),
      a.services.fonts.ready(["ui", "display"]),
    ]);
    check(
      first.environment === a && second.environment === b,
      "descendants inherit their target environment",
    );
    check(
      a.services.geometry.read().width === 180 && b.services.geometry.read().width === 260,
      "independent geometry",
    );
    check(a.services.geometry.read().scale === devicePixelRatio, "native scale");

    let resized = 0;
    const stopResize = a.services.geometry.subscribe(() => resized++);
    targets[0].style.width = "220px";
    // The observer, not a timeout, is the layout completion barrier.
    await new Promise((resolve) => {
      const observer = new ResizeObserver(() => {
        if (targets[0].clientWidth === 220) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(targets[0]);
    });
    check(
      resized > 0 &&
        a.services.geometry.read().width === 220 &&
        b.services.geometry.read().width === 260,
      "resize delivery stays local",
    );
    stopResize();

    let preferenceChanges = 0;
    a.services.preferences.subscribe(() => preferenceChanges++);
    setAccent(oldAccent === "red" ? "green" : "red");
    const initialPalette = a.services.preferences.read().palette.accent.rgb.join(",");
    await Promise.resolve();
    check(
      preferenceChanges > 0 &&
        initialPalette === b.services.preferences.read().palette.accent.rgb.join(","),
      "document preferences are observed by both hosts",
    );

    /** @type {string[]} */
    const keys = [];
    a.services.keyboard.push("a", (event) => {
      keys.push(`a:${event.kind}:${event.key}`);
      return true;
    });
    b.services.keyboard.push("b", (event) => {
      if (event.kind === "up") keys.push(`b:${event.kind}:${event.key}`);
      return true;
    });
    /** @param {Element} target @param {string} type @param {string} key */
    const sendKey = (target, type, key) =>
      target.dispatchEvent(
        new KeyboardEvent(type, {
          key,
          code: key,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    check(!sendKey(targets[0], "keydown", "F13"), "semantic consumption prevents native default");
    sendKey(targets[1], "keyup", "F14");
    check(keys.join(",") === "a:down:F13", "stray key-up has no acquired route");
    sendKey(targets[1], "keydown", "F14");
    sendKey(targets[1], "keyup", "F14");
    check(keys.join(",") === "a:down:F13,b:up:F14", "keyboard routing is scoped to each target");

    first.text("Updated");
    await Promise.resolve();
    check(
      targets[0].textContent.includes("Updated") && targets[1].textContent.includes("Second"),
      "owned microtask commits retained updates",
    );
    const bytes = await a.services.assets.read("data:application/octet-stream;base64,AQID");
    check(bytes.join(",") === "1,2,3", "browser asset reads return bytes");
    const abort = new AbortController();
    abort.abort();
    const aborted = await a.services.assets.read("fonts/gf-22.woff2", abort.signal).then(
      () => false,
      () => true,
    );
    check(aborted, "caller asset cancellation rejects");

    /** @type {string[]} */
    const activated = [];
    openMenu(
      {
        menu: new Menu().add(
          new Menu("Menu A").onClick(() => {
            activated.push("a");
          }),
        ),
      },
      a,
    );
    openMenu(
      {
        menu: new Menu().add(
          new Menu("Menu B").onClick(() => {
            activated.push("b");
          }),
        ),
      },
      b,
    );
    await until(() =>
      targets.every(
        (target) =>
          target.querySelector('[role="menu"]') instanceof HTMLElement &&
          getComputedStyle(target.querySelector('[role="menu"]')).visibility === "visible",
      ),
    );
    check(
      a.mountedRoots === 2 && b.mountedRoots === 2,
      "two native menu stacks stay open independently",
    );
    sendKey(targets[0], "keydown", "Enter");
    await until(() => a.mountedRoots === 1);
    check(
      activated.join(",") === "a" && b.mountedRoots === 2,
      "native menu activation leaves the other stack open",
    );
    sendKey(targets[1], "keydown", "Enter");
    await until(() => b.mountedRoots === 1);
    check(activated.join(",") === "a,b", "native menu keyboard routing reaches each owner");

    mounted.unmount();
    check(
      first.environment === null && a.mountedRoots === 0 && !targets[0].textContent,
      "unmount releases the target and environment",
    );
    b.mount(root);
    check(
      first.environment === b && b.mountedRoots === 2,
      "detached roots can move between environments",
    );
    let late = 0;
    a.services.scheduler.microtask(() => late++);
    a.services.scheduler.delay(0, () => late++);
    a.services.scheduler.frame(() => late++);
    const assetAfterDisposal = a.services.assets.read("fonts/gf-02.woff2").then(
      () => false,
      () => true,
    );
    const fontsAfterDisposal = a.services.fonts.ready(["ui"]).then(
      () => false,
      () => true,
    );
    a.dispose();
    await nextFrame();
    check(late === 0, "disposal cancels microtasks timers and frames");
    check(await assetAfterDisposal, "disposal rejects pending assets");
    check(await fontsAfterDisposal, "font completion cannot publish after disposal");
    sendKey(targets[0], "keydown", "F15");
    check(keys.length === 2, "disposal removes native keyboard listeners");
    check(
      b.mountedRoots === 2 && targets[1].textContent.includes("Updated"),
      "disposing one environment preserves the other",
    );
    b.dispose();
    check(
      root.lifecycle === "disposed" && other.lifecycle === "disposed" && !targets[1].textContent,
      "disposal releases every mounted root",
    );
    return { checks };
  } finally {
    a.dispose();
    b.dispose();
    targets.forEach((target) => {
      target.remove();
    });
    setAccent(oldAccent);
  }
}

/** Cross-root native hit paths carry retained identities, not control IDs. */
export async function runSemanticOutsidePressContract() {
  /** @type {string[]} */
  const checks = [];
  /** @param {boolean} condition @param {string} label */
  const check = (condition, label) => {
    if (!condition) throw new Error(`Outside press: ${label}`);
    checks.push(label);
  };
  const targets = [30, 650].map((left) => {
    const target = document.createElement("div");
    target.style.cssText = `position:fixed;left:${String(left)}px;top:40px;width:240px;height:240px;z-index:200000`;
    document.body.append(target);
    return target;
  });
  const [a, b] = targets.map((target) => createDomUiEnvironment(target));
  /** @param {Element|null} element */
  const send = (element) => {
    if (!element) throw new Error("Outside-press target is missing");
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        composed: true,
        pointerId: 1,
        button: 0,
        buttons: 1,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  };
  try {
    const leaf = new Box().ariaLabel("Outside source").text("Source child");
    const source = new Box().controlId("yore-context-menu-forged").child(leaf);
    const root = new Box().child(source);
    a.mount(root);
    const other = new Box().ariaLabel("Other source").text("Independent");
    b.mount(other);
    /** @type {OutsidePressSample[]} */
    const samples = [];
    let childCalls = 0,
      otherCalls = 0,
      closeOnPress = false;
    const receiverChild = new Box()
      .ariaLabel("Receiver child")
      .text("Inside")
      .onOutsidePress(() => {
        childCalls++;
      });
    const receiver = new Surface()
      .w(100)
      .h(40)
      .child(receiverChild)
      .onOutsidePress((event) => {
        if (event.id !== receiver.id) return;
        samples.push(event);
        if (closeOnPress) receiver.dispose();
      })
      .open(a);
    const otherReceiver = new Surface()
      .w(100)
      .h(40)
      .onOutsidePress(() => {
        otherCalls++;
      })
      .open(b);
    await Promise.all([receiver.whenReady(), otherReceiver.whenReady()]);
    const leafElement = targets[0].querySelector('[aria-label="Outside source"]');
    const receiverElement = targets[0].querySelector(".yore-surface");
    if (!receiverElement?.shadowRoot) throw new Error("Receiver surface shadow is missing");
    const childElement = receiverElement.shadowRoot.querySelector('[aria-label="Receiver child"]');
    send(childElement);
    check(samples.length === 0 && childCalls === 0, "a surface contains its shadow-root children");
    send(leafElement);
    check(samples.length === 1, "a sibling root emits an outside press");
    check(
      samples[0].targets.join(",") === [leaf.id, source.id, root.id].join(","),
      "target paths contain nearest semantic widgets and ancestors",
    );
    check(otherCalls === 0, "another target receives no outside press");
    source.controlId("renamed-source").flush();
    send(leafElement);
    check(
      samples[1].targets.join(",") === samples[0].targets.join(","),
      "changing native control IDs preserves semantic identity",
    );
    send(targets[1].querySelector('[aria-label="Other source"]'));
    check(
      samples.length === 2 && otherCalls === 1,
      "outside-press delivery stays in its input boundary",
    );
    const orphan = targets[0].querySelector("#renamed-source");
    source.dispose();
    root.flush();
    if (!orphan) throw new Error("Orphaned native target is missing");
    targets[0].append(orphan);
    orphan.id = "yore-context-menu-forged-again";
    send(orphan);
    check(
      samples[2].targets.length === 0,
      "disposed native realizations cannot retain semantic identity",
    );
    const priorChildCalls = childCalls;
    closeOnPress = true;
    send(orphan);
    check(
      receiver.lifecycle === "disposed" && childCalls === priorChildCalls,
      "root disposal stops descendant outside-press delivery",
    );
    send(orphan);
    check(samples.length === 4, "disposed roots no longer receive native events");
    return { checks };
  } finally {
    a.dispose();
    b.dispose();
    targets.forEach((target) => {
      target.remove();
    });
  }
}

export function runKeyboardOwnershipContract() {
  const target = document.createElement("div");
  document.body.append(target);
  const local = createDomUiEnvironment(target);
  const global = createDomUiEnvironment(document.body);
  const trace = [];
  local.services.keyboard.push("local-control", (event) => {
    trace.push(`local:${event.key}`);
    return event.key === "F18";
  });
  global.services.keyboard.push("global-fallback", (event) => {
    trace.push(`global:${event.key}`);
    return false;
  });
  /** @param {string} key */
  const send = (key) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        code: key,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  try {
    if (send("F18") || trace.join(",") !== "local:F18")
      throw new Error(`Local keyboard precedence: ${String(trace)}`);
    trace.length = 0;
    if (!send("F19") || trace.join(",") !== "local:F19,global:F19")
      throw new Error(`Keyboard fallback or duplicate delivery: ${String(trace)}`);
    trace.length = 0;
    local.dispose();
    send("F19");
    if (trace.join(",") !== "global:F19")
      throw new Error(`Disposed keyboard owner remained registered: ${String(trace)}`);
    return 3;
  } finally {
    local.dispose();
    global.dispose();
    target.remove();
  }
}
