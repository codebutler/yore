// Browser structural-projection checks. No physical input or IME acceptance.
export async function probeRichProjection() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const { buildRichTextProjection } =
    await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const { parseRichHtml } = await import("../../sdk/platform/renderer/rich-text-html.ts");
  const { wordProcessorPolicy } = await import("../../sdk/platform/renderer/rich-text-policy.ts");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0";
  document.body.append(host);
  const owner = new RichEditingWorker(() => false);
  const checks = {};
  try {
    let snapshot = await owner.open("<table><tr><td>A</td><td>B</td></tr></table>");
    snapshot = await owner.apply({
      session: owner.session,
      baseRevision: snapshot.state.revision,
      command: {
        type: "replace",
        label: "Insert",
        range: { from: 4, to: 4 },
        content: { type: "text", text: "X" },
      },
    });
    const projection = await buildRichTextProjection(document, snapshot.presentation.root);
    projection.install(host);
    checks.liveTable = host.innerHTML === snapshot.presentation.html;
    checks.offsetText = buildOffsetMap(host).text === snapshot.state.text;
    checks.rootMapsToHost = projection.nodeFor(snapshot.presentation.root) === host;
    const point = buildOffsetMap(snapshot.presentation.root).pointAt(
      snapshot.state.selection.focus,
      "end",
    );
    const range = document.createRange();
    range.setStart(projection.nodeFor(point.node), point.offset);
    range.collapse(true);
    checks.caret =
      buildOffsetMap(host).offsetOf(range.startContainer, range.startOffset) ===
      snapshot.state.selection.focus;
    let duplicate;
    try {
      projection.install(host);
    } catch (error) {
      duplicate = error;
    }
    checks.singleInstall = !!duplicate && host.innerHTML === snapshot.presentation.html;
    const fixtures = [
      "<p>A &amp; B<!--comment--><b>👩🏽‍💻 אבג</b></p>",
      '<svg class="fancytext" viewBox="0 0 10 10"><text x="1">Art</text><use xlink:href="#art" xmlns:xlink="http://www.w3.org/1999/xlink"></use></svg>',
      "<template><p>inert</p><template>nested</template></template><p>visible</p>",
      '<p><b>bold</b><span style="font-weight:normal;color:red">reset</span></p>',
    ];
    checks.fixtures = true;
    for (const fixture of fixtures) {
      const tree = parseRichHtml(
        fixture,
        wordProcessorPolicy(() => false),
      );
      const projected = await buildRichTextProjection(document, tree.root);
      projected.install(host);
      checks.fixtures &&= host.innerHTML === tree.html;
    }
    const svg = parseRichHtml(
      fixtures[1],
      wordProcessorPolicy(() => false),
    );
    const projectedSvg = await buildRichTextProjection(document, svg.root);
    projectedSvg.install(host);
    checks.svgNamespace =
      host.firstElementChild.namespaceURI === "http://www.w3.org/2000/svg" &&
      host.querySelector("use").getAttributeNS("http://www.w3.org/1999/xlink", "href") === "#art";
    const many = parseRichHtml(
      "<p>x</p>".repeat(600),
      wordProcessorPolicy(() => false),
    );
    const before = host.innerHTML;
    const abort = new AbortController();
    const reason = { kind: "projection retired" };
    let pauses = 0,
      caught;
    try {
      await buildRichTextProjection(document, many.root, {
        signal: abort.signal,
        yieldTask: async () => {
          pauses++;
          abort.abort(reason);
        },
      });
    } catch (error) {
      caught = error;
    }
    checks.canceled = caught === reason && pauses === 1 && host.innerHTML === before;
    const abortInstall = new AbortController();
    const pending = await buildRichTextProjection(document, svg.root, {
      signal: abortInstall.signal,
    });
    abortInstall.abort(reason);
    try {
      pending.install(host);
    } catch (error) {
      caught = error;
    }
    checks.canceledInstall = caught === reason && host.innerHTML === before;
    return { checks, failureCount: Object.values(checks).filter((value) => !value).length };
  } finally {
    host.remove();
    await owner.dispose();
  }
}
