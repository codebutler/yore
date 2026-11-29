import { radioFixture } from "../../../sdk/gui/internal/fixtures/radio.ts";
import { Checkbox } from "../../../sdk/gui/internal/widgets/checkbox.ts";
import { Button } from "../../../sdk/gui/internal/widgets/button.ts";
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { Radio } from "../../../sdk/gui/internal/widgets/radio.ts";
import { createSemanticGroupScope } from "../../../sdk/gui/internal/semantic-group-scope.ts";
import { DomWidgetRenderer } from "../../../sdk/platform/renderer/dom/dom-renderer.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";

/** @param {ParentNode} root @param {string} selector */
function inputControl(root, selector) {
  const control = root.querySelector(selector);
  if (!(control instanceof HTMLInputElement))
    throw new Error(`Missing native check control ${selector}`);
  return control;
}

export function mountRadioFixture(multipleChecked = false) {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:80px;height:80px;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const fixture = radioFixture(multipleChecked);
  /** @type {{index:number,checked:boolean}[]} */
  const changes = [];
  let focused = -1;
  fixture.radios.forEach((radio, index) =>
    radio.onFocusEvent((event) => {
      if (event.focused) focused = index;
      else if (focused === index) focused = -1;
    }),
  );
  fixture.radios.forEach((radio, index) =>
    radio.onChange((checked) => changes.push({ index, checked })),
  );
  environment.mount(fixture.root);
  return {
    ...fixture,
    changes,
    focus: () => focused,
    states: () =>
      fixture.radios.map((radio) => ({
        checked: radio.isChecked(),
        semantic: radio.state.semantics.checked,
      })),
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

export function mountNativeCheckOverlapContract() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:700px;top:20px;z-index:2147483647;background:white;padding:8px";
  host.innerHTML = `<input aria-label="Overlap checkbox" type="checkbox"><input aria-label="Overlap radio A" name="overlap" type="radio" checked><input aria-label="Overlap radio B" name="overlap" type="radio">`;
  document.body.append(host);
  const checkbox = inputControl(host, '[aria-label="Overlap checkbox"]');
  const radioA = inputControl(host, '[aria-label="Overlap radio A"]');
  const radioB = inputControl(host, '[aria-label="Overlap radio B"]');
  /** @type {{control:string|null,type:string,trusted:boolean,checkbox:boolean,radioA:boolean,radioB:boolean}[]} */
  const trace = [];
  for (const control of [checkbox, radioA, radioB])
    for (const type of ["pointerdown", "pointerup", "click", "input", "change"])
      control.addEventListener(type, (event) => {
        trace.push({
          control: control.getAttribute("aria-label"),
          type,
          trusted: event.isTrusted,
          checkbox: checkbox.checked,
          radioA: radioA.checked,
          radioB: radioB.checked,
        });
      });
  return {
    reset() {
      trace.length = 0;
      checkbox.checked = false;
      radioA.checked = true;
      radioB.checked = false;
    },
    clickCheckbox: () => {
      checkbox.click();
    },
    clickRadioB: () => {
      radioB.click();
    },
    read: () => ({
      checkbox: checkbox.checked,
      radioA: radioA.checked,
      radioB: radioB.checked,
      trace: [...trace],
    }),
    dispose: () => {
      host.remove();
    },
  };
}

export function mountDomCheckTransactionFixture() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:700px;top:120px;z-index:2147483647;background:white;padding:8px";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const defaultA = new Radio(true).group("same-name").controlId("default-radio-a");
  const defaultB = new Radio(true).group("same-name").controlId("default-radio-b");
  const defaultMountA = environment.mount(new Box().flow("column").child(defaultA));
  const defaultMountB = environment.mount(new Box().flow("column").child(defaultB));
  const defaultNames = [
    inputControl(host, "#default-radio-a").name,
    inputControl(host, "#default-radio-b").name,
  ];
  const defaultStates = [defaultA.isChecked(), defaultB.isChecked()];
  defaultMountB.dispose();
  defaultMountA.dispose();
  const semanticGroupScope = createSemanticGroupScope();
  const firstRoot = new Box().flow("column");
  const secondRoot = new Box().flow("column");
  const failureRootA = new Box().flow("column");
  const failureRootB = new Box().flow("column");
  const first = new Radio(true).group("shared").controlId("transaction-radio-a");
  const authoredPeer = new Radio().group("shared").controlId("transaction-radio-c");
  const second = new Radio().group("shared").controlId("transaction-radio-b");
  const authoredCheckbox = new Checkbox().controlId("transaction-checkbox");
  const overlapCheckbox = new Checkbox().controlId("migrated-overlap-checkbox");
  const overlapRadioA = new Radio(true)
    .group("overlap-shared")
    .controlId("migrated-overlap-radio-a");
  const overlapRadioB = new Radio().group("overlap-shared").controlId("migrated-overlap-radio-b");
  const lifecycleCheckbox = new Checkbox().controlId("lifecycle-checkbox");
  const incomingFront = new Radio(true).group("shared").controlId("incoming-front-radio");
  const failureRadioA = new Radio(true).group("failure-shared").controlId("failure-radio-a");
  const failureRadioB = new Radio().group("failure-shared").controlId("failure-radio-b");
  const throwingCheckbox = new Checkbox().controlId("throwing-checkbox");
  firstRoot.children([
    first,
    authoredPeer,
    authoredCheckbox,
    overlapCheckbox,
    overlapRadioA,
    overlapRadioB,
    lifecycleCheckbox,
  ]);
  secondRoot.child(second);
  failureRootA.children([failureRadioA, throwingCheckbox]);
  failureRootB.child(failureRadioB);
  const firstMount = environment.mount(firstRoot, { semanticGroupScope });
  const secondMount = environment.mount(secondRoot, { semanticGroupScope });
  const failureMountA = environment.mount(failureRootA, { semanticGroupScope });
  const failureMountB = environment.mount(failureRootB, { semanticGroupScope });
  let failureNativeChanges = 0;
  let throwNextPress = true;
  let throwingPresses = 0;
  host.querySelector("#failure-radio-b").addEventListener("change", () => {
    failureNativeChanges += 1;
  });
  throwingCheckbox.onClick(() => {
    throwingPresses += 1;
    if (!throwNextPress) return { type: "ignored" };
    throwNextPress = false;
    throw new Error("injected check press failure");
  });
  /** @type {{stage:string,name:string,checked:boolean}[]} */
  const trace = [];
  let nativeChangeBubbles = 0;
  /** @type {"ignored"|"prevent-default"|"stop-propagation"} */
  let checkboxChangeResponse = "ignored";
  let mutateLifecycleOnPress = false;
  let lifecyclePresses = 0;
  host.addEventListener("change", () => {
    nativeChangeBubbles += 1;
  });
  /** @type {[string, Radio|Checkbox][]} */
  const observed = [
    ["a", first],
    ["b", second],
    ["c", authoredPeer],
    ["checkbox", authoredCheckbox],
  ];
  for (const [name, control] of observed) {
    control.onClick(() => {
      trace.push({ stage: "press", name, checked: control.isChecked() });
      return { type: "ignored" };
    });
    control.onChange((checked) => trace.push({ stage: "change", name, checked }));
  }
  overlapCheckbox.onChangeEvent(() => ({ type: checkboxChangeResponse }));
  lifecycleCheckbox.onClick(() => {
    lifecyclePresses += 1;
    if (!mutateLifecycleOnPress) return { type: "ignored" };
    mutateLifecycleOnPress = false;
    firstRoot.remove(lifecycleCheckbox);
    firstRoot.append(lifecycleCheckbox);
    firstRoot.flush();
    return { type: "ignored" };
  });
  /** @param {string} id */
  const readNative = (id) => {
    const control = inputControl(host, `#${id}`);
    return {
      checked: control.checked,
      ariaChecked: control.getAttribute("aria-checked"),
      name: control.name,
    };
  };
  const read = () => ({
    semantic: {
      a: first.isChecked(),
      b: second.isChecked(),
      c: authoredPeer.isChecked(),
      checkbox: authoredCheckbox.isChecked(),
    },
    native: {
      a: readNative("transaction-radio-a"),
      b: readNative("transaction-radio-b"),
      c: readNative("transaction-radio-c"),
      checkbox: readNative("transaction-checkbox"),
    },
    trace: [...trace],
    overlap: {
      checkbox: overlapCheckbox.isChecked(),
      radioA: overlapRadioA.isChecked(),
      radioB: overlapRadioB.isChecked(),
    },
    nativeChangeBubbles,
    lifecycle: { checked: lifecycleCheckbox.isChecked(), presses: lifecyclePresses },
  });
  return {
    read,
    defaultIsolation: { names: defaultNames, states: defaultStates },
    clearTrace: () => (trace.length = 0),
    cancelCheckboxWithAuthoredWrite() {
      authoredCheckbox.onClick(() => {
        authoredCheckbox.checked(true);
        return { type: "prevent-default" };
      });
    },
    cancelRadioWithPeerWrite() {
      second.onClick(() => {
        authoredPeer.checked(true);
        return { type: "prevent-default" };
      });
    },
    activateCheckbox: () => authoredCheckbox.activate(),
    activateSecond: () => second.activate(),
    /** @param {boolean} value */
    setCheckbox(value) {
      authoredCheckbox.checked(value).flush();
    },
    /** @param {typeof checkboxChangeResponse} value */
    setCheckboxChangeResponse(value) {
      checkboxChangeResponse = value;
      nativeChangeBubbles = 0;
    },
    resetOverlap() {
      overlapCheckbox.checked(false);
      overlapRadioA.checked(true);
      overlapRadioB.checked(false).flush();
    },
    activateOverlapCheckbox: () => overlapCheckbox.activate(),
    activateOverlapRadioB: () => overlapRadioB.activate(),
    mutateLifecycleOnNextPress() {
      mutateLifecycleOnPress = true;
    },
    insertCheckedAtFront() {
      const incumbent = host.querySelector("#transaction-radio-c");
      firstRoot.insert(incomingFront, 0);
      firstRoot.flush();
      const incoming = inputControl(host, "#incoming-front-radio");
      return {
        sameIncumbentNode: host.querySelector("#transaction-radio-c") === incumbent,
        semantic: {
          incoming: incomingFront.isChecked(),
          a: first.isChecked(),
          b: second.isChecked(),
          c: authoredPeer.isChecked(),
        },
        native: {
          incoming: { checked: incoming.checked, name: incoming.name },
          a: readNative("transaction-radio-a"),
          b: readNative("transaction-radio-b"),
          c: readNative("transaction-radio-c"),
        },
      };
    },
    /** @param {boolean} value */
    emitUnpairedCheckboxChange(value) {
      const control = inputControl(host, "#transaction-checkbox");
      control.checked = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    },
    failSecondProjectionDuringActivation() {
      const prototype = DomWidgetRenderer.prototype;
      // Preserve the receiver with original.apply(this, args), and restore in finally.
      // oxlint-disable-next-line typescript/unbound-method
      const original = prototype.prepareCheckProjection;
      let preparedCount = 0;
      let injected = false;
      prototype.prepareCheckProjection = function (...args) {
        const prepared = original.apply(this, args);
        preparedCount += 1;
        if (preparedCount !== 2) return prepared;
        return {
          ...prepared,
          commit() {
            injected = true;
            throw new Error("injected second DOM check projection failure");
          },
        };
      };
      let error = null;
      try {
        failureRadioB.activate();
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      } finally {
        prototype.prepareCheckProjection = original;
      }
      return {
        error,
        injected,
        preparedCount,
        failureState: {
          semantic: [failureRadioA.isChecked(), failureRadioB.isChecked()],
          native: [readNative("failure-radio-a"), readNative("failure-radio-b")],
          nativeChanges: failureNativeChanges,
        },
        state: read(),
      };
    },
    throwThenActivateAgain() {
      throwingCheckbox.activate();
      const first = {
        semantic: throwingCheckbox.isChecked(),
        native: inputControl(host, "#throwing-checkbox").checked,
        presses: throwingPresses,
      };
      throwingCheckbox.activate();
      return {
        first,
        second: {
          semantic: throwingCheckbox.isChecked(),
          native: inputControl(host, "#throwing-checkbox").checked,
          presses: throwingPresses,
        },
      };
    },
    failPartialMount() {
      const before = host.childElementCount;
      // Preserve the receiver with original.apply(this, nodes), and restore in finally.
      // oxlint-disable-next-line typescript/unbound-method
      const original = host.append;
      host.append = function (...nodes) {
        if (nodes.some((node) => node instanceof HTMLElement && node.tagName !== "STYLE"))
          throw new Error("injected DOM root append failure");
        original.apply(this, nodes);
      };
      let error = null;
      try {
        environment.mount(new Box().flow("column").child(new Radio(true).group("shared")), {
          semanticGroupScope,
        });
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      } finally {
        host.append = original;
      }
      return { before, after: host.childElementCount, error, state: read() };
    },
    dispose() {
      failureMountB.dispose();
      failureMountA.dispose();
      secondMount.dispose();
      firstMount.dispose();
      environment.dispose();
      host.remove();
    },
  };
}

export function mountShadowCheckScopeFixture() {
  const owner = document.createElement("div");
  owner.style.cssText =
    "position:fixed;left:520px;top:260px;z-index:2147483647;background:white;padding:8px;display:flex;gap:12px";
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  owner.append(hostA, hostB);
  document.body.append(owner);
  const shadowA = hostA.attachShadow({ mode: "open" });
  const shadowB = hostB.attachShadow({ mode: "open" });
  const environment = createDomUiEnvironment(owner);
  const semanticGroupScope = createSemanticGroupScope();
  const radioA = new Radio(true).group("shadow-shared").controlId("shadow-radio-a");
  const buttonA = new Button("Between A").controlId("shadow-button-a");
  const buttonB = new Button("Between B").controlId("shadow-button-b");
  const radioB = new Radio().group("shadow-shared").controlId("shadow-radio-b");
  const rootA = new Box().flow("column").children([radioA, buttonA]);
  const rootB = new Box().flow("column").children([buttonB, radioB]);
  const rendererA = new DomWidgetRenderer(shadowA, "direct");
  const rendererB = new DomWidgetRenderer(shadowB, "direct");
  const mountA = rootA.mount(rendererA, shadowA, environment, { semanticGroupScope });
  const mountB = rootB.mount(rendererB, shadowB, environment, { semanticGroupScope });
  /** @type {{stage:string,checked:boolean}[]} */
  const arrowTrace = [];
  let preventArrow = false;
  radioB.onClick(() => {
    arrowTrace.push({ stage: "press", checked: radioB.isChecked() });
    if (!preventArrow) return { type: "ignored" };
    radioA.checked(true);
    return { type: "prevent-default" };
  });
  radioB.onChange((checked) => arrowTrace.push({ stage: "change", checked }));
  const deepestActiveId = () => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active?.id ?? "";
  };
  return {
    selectB() {
      radioB.checked(true).flush();
    },
    resetArrow(prevent = false) {
      preventArrow = prevent;
      arrowTrace.length = 0;
      radioA.checked(true);
      radioB.checked(false).flush();
      radioA.focus();
    },
    focusA: () => radioA.focus(),
    focusButtonA: () => buttonA.focus(),
    read: () => ({
      semantic: [radioA.isChecked(), radioB.isChecked()],
      native: [
        inputControl(shadowA, "#shadow-radio-a").checked,
        inputControl(shadowB, "#shadow-radio-b").checked,
      ],
      names: [
        inputControl(shadowA, "#shadow-radio-a").name,
        inputControl(shadowB, "#shadow-radio-b").name,
      ],
      rootsDifferent:
        shadowA.querySelector("#shadow-radio-a").getRootNode() !==
        shadowB.querySelector("#shadow-radio-b").getRootNode(),
      active: deepestActiveId(),
      arrowTrace: [...arrowTrace],
    }),
    dispose() {
      mountB.dispose();
      mountA.dispose();
      environment.dispose();
      owner.remove();
    },
  };
}

export function mountCheckboxFormContract() {
  const form = document.createElement("form");
  form.style.cssText =
    "position:fixed;left:520px;top:420px;z-index:2147483647;background:white;padding:8px";
  const nativeSubmit = document.createElement("button");
  nativeSubmit.type = "submit";
  nativeSubmit.textContent = "Native submit";
  form.append(nativeSubmit);
  document.body.append(form);
  const environment = createDomUiEnvironment(form);
  const checkbox = new Checkbox("Form checkbox").controlId("form-checkbox");
  environment.mount(new Box().flow("column").child(checkbox));
  let submits = 0;
  let presses = 0;
  form.addEventListener("submit", (event) => {
    submits += 1;
    event.preventDefault();
  });
  checkbox.onClick(() => {
    presses += 1;
  });
  return {
    focus: () => checkbox.focus(),
    read: () => ({ checked: checkbox.isChecked(), submits, presses }),
    dispose() {
      environment.dispose();
      form.remove();
    },
  };
}
