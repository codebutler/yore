/** @import * as WidgetTypes from "../../../sdk/gui/internal/widgets/widget.ts" */
import {
  transformedScrollCases,
  transformedScrollFixture,
  roundedOverflowFixture,
  roundedOverflowPoints,
  mixedOverflowFixture,
  mixedOverflowCases,
  scrollViewFixture,
  scrollAlignmentCases,
  nestedScrollViewFixture,
} from "../../../sdk/gui/internal/fixtures/scroll-view.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";
import { Color } from "../../../sdk/std/color.ts";
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { Window } from "../../../sdk/gui/internal/widgets/window.ts";

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
// Renderer calls and native events can change these DOM properties between reads.
/** @param {Element} element */
const scrollTop = (element) => element.scrollTop;
/** @param {Element} element */
const scrollHeight = (element) => element.scrollHeight;

export async function runWindowBodyScrollContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:240px;height:180px";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  /** @type {WidgetTypes.ScrollSample[]} */
  const events = [];
  let bodyPresses = 0;
  const pressCount = () => bodyPresses;
  const eventCountNow = () => events.length;
  /** @param {Window} body */
  const configureBody = (body) =>
    body
      .boxContent()
      .p(5)
      .border(Color.rgb(0, 0, 0), 2)
      .overflow("auto")
      .onScroll((event) => {
        events.push(event);
      })
      .onClick(() => bodyPresses++)
      .child(new Box().w(60).h(250).flexNone());
  /** @param {string} name */
  const makeWindow = (name) => {
    const root = new Window({ frame: { name, width: 100, height: 80 } });
    configureBody(root);
    return root;
  };
  const elements = () => {
    const outer = Array.from(host.querySelectorAll(".yore-window-body")).at(-1);
    const inner = outer?.shadowRoot?.querySelector("[data-yore-window-content]");
    if (!(outer instanceof HTMLElement) || !(inner instanceof HTMLElement))
      throw new Error("WindowBody host projection is missing");
    return { outer, inner };
  };
  try {
    const first = makeWindow("Body scroll first");
    environment.mount(first);
    first.reveal(false);
    first.flush();
    const initialMeasure = first.measureLayout();
    const { outer: oldOuter, inner: oldInner } = elements();
    oldInner.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    if (pressCount() !== 1)
      throw new Error("body inner pointer route did not retain semantic identity");
    first.scrollTo(0, 50);
    if (scrollTop(oldInner) !== 50 || scrollTop(oldOuter) !== 0)
      throw new Error(
        `body scroll-to routed to ${String(scrollTop(oldOuter))}/${String(scrollTop(oldInner))}`,
      );
    first.scrollToEnd();
    const end = oldInner.scrollHeight - oldInner.clientHeight;
    if (scrollTop(oldInner) !== end || scrollTop(oldOuter) !== 0)
      throw new Error(
        `body scroll-to-end routed to ${String(scrollTop(oldOuter))}/${String(scrollTop(oldInner))}`,
      );
    await nextFrame();
    await nextFrame();
    events.length = 0;
    oldInner.scrollTop = 30;
    await nextFrame();
    await nextFrame();
    const observed = events.at(0);
    if (
      events.length !== 1 ||
      observed?.top !== 30 ||
      observed.width !== oldInner.scrollWidth ||
      observed.height !== oldInner.scrollHeight
    )
      throw new Error(
        `body native scroll observation used the wrong owner: ${JSON.stringify(observed)}`,
      );

    // Window now IS its content host; replacing a separate frame-owned body
    // is no longer a supported contract. Exercise an independent Window and
    // retirement of the original owner instead of simulating that old API.
    const independent = makeWindow("Body scroll independent");
    environment.mount(independent);
    independent.reveal(false);
    independent.flush();
    const independentMeasure = independent.measureLayout();
    const { outer, inner } = elements();
    if (inner === oldInner || scrollTop(inner) !== 0 || scrollTop(outer) !== 0)
      throw new Error("independent Window reused stale scroll ownership");
    const staleTop = scrollTop(oldInner);
    independent.scrollTo(0, 40);
    if (scrollTop(inner) !== 40 || scrollTop(oldInner) !== staleTop)
      throw new Error("independent Window command reached the wrong inner node");
    first.dispose();
    // Settle the independent Window's legitimate native scroll notification
    // before checking that the retired Window no longer routes events.
    await nextFrame();
    await nextFrame();
    const eventCount = events.length;
    oldInner.dispatchEvent(new Event("scroll"));
    oldInner.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await nextFrame();
    if (eventCountNow() !== eventCount) throw new Error("disposed body retained scroll routing");
    if (pressCount() !== 1) throw new Error("disposed body retained pointer routing");
    // Disposed widgets deliberately make commands inert and keep fluent identity.
    const retiredTop = scrollTop(oldInner);
    if (
      first.scrollTo(0, 1) !== first ||
      scrollTop(oldInner) !== retiredTop ||
      scrollTop(inner) !== 40
    )
      throw new Error("disposed Window command changed retired or independent scroll ownership");
    independent.dispose();
    const independentRetiredTop = scrollTop(inner);
    if (independent.scrollTo(0, 1) !== independent || scrollTop(inner) !== independentRetiredTop)
      throw new Error("disposed independent Window command retained scroll ownership");
    return {
      initialMeasure,
      independentMeasure,
      scrollEnd: end,
      bodyPresses,
      observed: { top: observed.top, width: observed.width, height: observed.height },
    };
  } finally {
    environment.dispose();
    host.remove();
  }
}

export async function runScrollViewContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:20px;height:20px";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const { root, rows } = scrollViewFixture();
  environment.mount(root);
  try {
    const results = [];
    for (const { block, top } of scrollAlignmentCases) {
      root.scrollTo(0, 0);
      rows[2].scrollIntoView(block);
      const relativeTop = rows[2].rect().top - root.rect().top;
      if (relativeTop !== 20 - top)
        throw new Error(`${block}: row is at ${String(relativeTop)}, expected ${String(20 - top)}`);
      results.push({ block, top: 20 - relativeTop });
    }
    root.scrollTo(0, 10);
    rows[2].scrollIntoView("nearest");
    if (rows[2].rect().top - root.rect().top !== 10)
      throw new Error("Visible target moved unnecessarily");
    root.dispose();
    const nested = nestedScrollViewFixture();
    environment.mount(nested.root);
    nested.rows[3].scrollIntoView("nearest");
    const outerTop = nested.root.rect().top,
      innerTop = nested.inner.rect().top;
    const rowTop = nested.rows[3].rect().top;
    if (innerTop !== outerTop || rowTop - outerTop !== 10)
      throw new Error("Nested target was not revealed in both viewports");
    results.push({ block: "nested-nearest", top: 20, innerTop: 20 });
    return await Promise.resolve(results);
  } finally {
    environment.dispose();
    host.remove();
  }
}

export function mountWheelScrollContract() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:20px;height:20px;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const { root, inner, rows } = nestedScrollViewFixture();
  environment.mount(root);
  root.scrollTo(0, 20);
  let prevent = false;
  root.onWheel(() => (prevent ? { type: "prevent-default" } : { type: "stop-propagation" }));
  root.flush();
  return {
    read() {
      return {
        outer: 20 - (inner.rect().top - root.rect().top),
        inner: inner.rect().top - rows[0].rect().top,
      };
    },
    /** @param {boolean} value */
    prevent(value) {
      prevent = value;
    },
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

export function runMixedOverflowContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:20px;height:20px";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const results = [];
  try {
    for (const entry of mixedOverflowCases) {
      const { root, child } = mixedOverflowFixture(entry);
      environment.mount(root);
      root.scrollTo(999, 999);
      const left = root.rect().left - child.rect().left;
      const top = root.rect().top - child.rect().top;
      if (left !== entry.left || top !== entry.top)
        throw new Error(`Overflow ${String(entry.x)}/${entry.y}: ${String(left)},${String(top)}`);
      root.overflow("visible");
      root.flush();
      if (child.rect().left !== root.rect().left || child.rect().top !== root.rect().top)
        throw new Error("Visible overflow retained scroll offsets");
      results.push({ left, top });
      root.dispose();
    }
    return results;
  } finally {
    environment.dispose();
    host.remove();
  }
}

export function runRoundedOverflowContract() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:20px;height:20px;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const { root, child } = roundedOverflowFixture();
  let presses = 0;
  child.onClick(() => {
    presses++;
  });
  environment.mount(root);
  try {
    for (const point of roundedOverflowPoints) {
      const previous = presses;
      const x = root.rect().left + point.x,
        y = root.rect().top + point.y;
      document.elementFromPoint(x, y)?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          clientX: x,
          clientY: y,
        }),
      );
      if (presses - previous !== (point.child ? 1 : 0))
        throw new Error(`Rounded overflow hit mismatch at ${String(point.x)},${String(point.y)}`);
    }
    return roundedOverflowPoints.length;
  } finally {
    environment.dispose();
    host.remove();
  }
}

export function runTransformedScrollContract() {
  const results = [];
  for (const kind of transformedScrollCases) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:20px;top:20px;width:80px;height:80px";
    document.body.append(host);
    const environment = createDomUiEnvironment(host);
    const { root, child, expectedTop, expectedVisualTop } = transformedScrollFixture(kind);
    root.controlId("transformed-scroll-fixture");
    environment.mount(root);
    root.flush();
    try {
      const element = host.querySelector("#transformed-scroll-fixture");
      if (scrollHeight(element) !== 80)
        throw new Error(`${kind}: scrollHeight ${String(element.scrollHeight)}`);
      child.scrollIntoView("nearest");
      if (
        scrollTop(element) !== expectedTop ||
        child.rect().top - root.rect().top !== expectedVisualTop
      )
        throw new Error(
          `${kind}: scrollTop ${String(scrollTop(element))}, relative visual top ${String(child.rect().top - root.rect().top)}`,
        );
      root.scrollTo(0, 999);
      if (scrollTop(element) !== 40 || scrollHeight(element) !== 80)
        throw new Error(`${kind}: unstable transformed scroll range`);
      results.push(kind);
    } finally {
      environment.dispose();
      host.remove();
    }
  }
  return results;
}
