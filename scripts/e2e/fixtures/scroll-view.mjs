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
} from "/sdk/gui/internal/fixtures/scroll-view.ts";
import { createDomUiEnvironment } from "/sdk/platform/renderer/dom/dom-ui-environment.ts";
import { Box } from "/sdk/gui/internal/widgets/box.ts";
import { Window } from "/sdk/gui/internal/widgets/window.ts";
import { WindowBody } from "/sdk/gui/internal/widgets/window-body.ts";

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

export async function runWindowBodyScrollContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:240px;height:180px";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const events = [];
  let bodyPresses = 0;
  const configureBody = (body) =>
    body
      .boxContent()
      .p(5)
      .border({ rgb: [0, 0, 0], opacity: 1 }, 2)
      .overflow("auto")
      .onScrollEvent((event) => events.push(event))
      .onClick(() => bodyPresses++)
      .child(new Box().w(60).h(250).flexNone());
  const makeWindow = (name) => {
    const root = new Window({ frame: { name, width: 100, height: 80 } });
    configureBody(root.body);
    return root;
  };
  const elements = () => {
    const outer = host.querySelector(".yore-window-body");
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
    const initialMeasure = first.body.measureLayout();
    const { outer: oldOuter, inner: oldInner } = elements();
    oldInner.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    if (bodyPresses !== 1)
      throw new Error("body inner pointer route did not retain semantic identity");
    first.body.scrollTo(0, 50);
    if (oldInner.scrollTop !== 50 || oldOuter.scrollTop !== 0)
      throw new Error(`body scroll-to routed to ${oldOuter.scrollTop}/${oldInner.scrollTop}`);
    first.body.scrollToEnd();
    const end = oldInner.scrollHeight - oldInner.clientHeight;
    if (oldInner.scrollTop !== end || oldOuter.scrollTop !== 0)
      throw new Error(`body scroll-to-end routed to ${oldOuter.scrollTop}/${oldInner.scrollTop}`);
    await nextFrame();
    await nextFrame();
    events.length = 0;
    oldInner.scrollTop = 30;
    await nextFrame();
    await nextFrame();
    const observed = events[0];
    if (
      events.length !== 1 ||
      observed?.top !== 30 ||
      observed.width !== oldInner.scrollWidth ||
      observed.height !== oldInner.scrollHeight
    )
      throw new Error(
        `body native scroll observation used the wrong owner: ${JSON.stringify(observed)}`,
      );

    const replacement = configureBody(new WindowBody());
    if (!first.remove(first.body)) throw new Error("mounted frame did not detach its old body");
    first.append(replacement);
    first.flush();
    const eventCount = events.length;
    oldInner.dispatchEvent(new Event("scroll"));
    oldInner.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await nextFrame();
    if (events.length !== eventCount) throw new Error("disposed body retained scroll routing");
    if (bodyPresses !== 1) throw new Error("disposed body retained pointer routing");
    let detachedRejected = false;
    try {
      first.body.scrollTo(0, 1);
    } catch {
      detachedRejected = true;
    }
    if (!detachedRejected) throw new Error("detached body accepted a scroll command");
    const { outer, inner } = elements();
    if (inner === oldInner || inner.scrollTop !== 0 || outer.scrollTop !== 0)
      throw new Error("replacement body reused stale scroll ownership");
    const staleTop = oldInner.scrollTop;
    replacement.scrollTo(0, 40);
    if (inner.scrollTop !== 40 || oldInner.scrollTop !== staleTop)
      throw new Error("replacement body command reached the wrong inner node");
    const replacementMeasure = replacement.measureLayout();
    first.dispose();
    let disposedRejected = false;
    try {
      replacement.scrollTo(0, 1);
    } catch {
      disposedRejected = true;
    }
    if (!disposedRejected) throw new Error("disposed replacement body accepted a command");
    return {
      initialMeasure,
      replacementMeasure,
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
        throw new Error(`${block}: row is at ${relativeTop}, expected ${20 - top}`);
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
    return results;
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
        throw new Error(`Overflow ${entry.x}/${entry.y}: ${left},${top}`);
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
        throw new Error(`Rounded overflow hit mismatch at ${point.x},${point.y}`);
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
      if (element.scrollHeight !== 80)
        throw new Error(`${kind}: scrollHeight ${element.scrollHeight}`);
      child.scrollIntoView("nearest");
      if (
        element.scrollTop !== expectedTop ||
        child.rect().top - root.rect().top !== expectedVisualTop
      )
        throw new Error(
          `${kind}: scrollTop ${element.scrollTop}, relative visual top ${child.rect().top - root.rect().top}`,
        );
      root.scrollTo(0, 999);
      if (element.scrollTop !== 40 || element.scrollHeight !== 80)
        throw new Error(`${kind}: unstable transformed scroll range`);
      results.push(kind);
    } finally {
      environment.dispose();
      host.remove();
    }
  }
  return results;
}
