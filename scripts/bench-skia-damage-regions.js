(async () => {
  const bench = globalThis.yoreSkiaDamageBench;
  const phases = globalThis.yoreSkiaPhases;
  const pictures = globalThis.yoreSkiaPictures;
  if (!bench || !phases || !pictures) throw new Error("Skia phase/damage probe missing");
  const roots = { small: 513, glyphs: 552 };
  const nodes = {
    small: bench
      .nodes(roots.small)
      .filter((x) => x.kind === "box" && x.rect.width === 22 && x.rect.height === 22)
      .map((x) => x.id)
      .slice(0, 23),
    glyphs: bench
      .nodes(roots.glyphs)
      .filter((x) => x.kind === "box" && x.rect.width === 32 && x.rect.height === 32)
      .map((x) => x.id)
      .slice(0, 23),
  };
  if (nodes.small.length !== 23 || nodes.glyphs.length !== 23)
    throw new Error(`Not enough tiles: ${JSON.stringify(nodes)}`);
  const results = [];
  const arms = ["full", "partial4", "partial8", "partial24"];
  for (const window of ["small", "glyphs"]) {
    for (const count of [4, 8, 12, 16, 23]) {
      for (let rep = 0; rep < 8; rep++) {
        const order = arms.map((_, index) => arms[(index + rep) % arms.length]);
        for (const arm of order) {
          await new Promise((resolve) => setTimeout(resolve, 30));
          globalThis.yoreSkiaRegionLimit = arm === "full" ? 8 : Number(arm.slice(7));
          const root = roots[window];
          const before = performance.now();
          if (arm === "full") bench.full(root);
          else bench.invalidate(root, nodes[window].slice(0, count));
          let event;
          const deadline = performance.now() + 1000;
          while (performance.now() < deadline) {
            event = pictures.events.find((x) => x.id === root && x.at >= before);
            if (event) break;
            await new Promise((resolve) => setTimeout(resolve, 4));
          }
          if (!event) throw new Error(`No picture outcome for ${window}/${count}/${arm}`);
          const frame = phases.frames.find((x) => x.start <= event.at && event.at <= x.end);
          const rootPaint = frame?.roots.find((x) => x.id === root)?.ms;
          results.push({
            window,
            count,
            arm,
            rep,
            outcome: event.outcome,
            rootPaint,
            frameMs: frame?.end - frame?.start,
            flushMs: frame?.flushMs,
          });
        }
      }
    }
  }
  globalThis.__skiaDamageRegionResults = results;
  const q = (v, p) => {
    v = v.filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? +v[Math.ceil(p * v.length) - 1].toFixed(2) : null;
  };
  return {
    env: {
      gl: (() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        const ext = gl?.getExtension("WEBGL_debug_renderer_info");
        return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
      })(),
      dpr: devicePixelRatio,
    },
    summary: Object.fromEntries(
      ["small", "glyphs"].map((window) => [
        window,
        Object.fromEntries(
          [4, 8, 12, 16, 23].map((count) => [
            count,
            Object.fromEntries(
              arms.map((arm) => {
                const group = results.filter(
                  (x) => x.window === window && x.count === count && x.arm === arm,
                );
                return [
                  arm,
                  {
                    p50: q(
                      group.map((x) => x.rootPaint),
                      0.5,
                    ),
                    p95: q(
                      group.map((x) => x.rootPaint),
                      0.95,
                    ),
                    outcomes: group.map((x) => x.outcome),
                  },
                ];
              }),
            ),
          ]),
        ),
      ]),
    ),
  };
})();
