import { expect, test } from "bun:test";
import { createVectorSurface } from "./vector-surface.ts";

test("vector surface preserves Burst gradient and filter attributes", () => {
  const surface = createVectorSurface();
  const gradient = surface.el("linearGradient", { id: "gradient", x1: "-50%", x2: "200%" });
  gradient.appendChild(surface.el("stop", { offset: 0.5, "stop-color": "#123456" }));
  const filter = surface.el("filter", {
    id: "shadow",
    x: "-50%",
    y: "-50%",
    width: "200%",
    height: "200%",
  });
  const shape = surface.el("rect", { x: 1, y: 2, width: 3, height: 4 });
  shape.setAttribute("filter", "url(#shadow)");
  surface.content.replaceChildren(gradient, filter, shape);

  expect(surface.content.nodes).toEqual([
    {
      tag: "linearGradient",
      attrs: { id: "gradient", x1: "-50%", x2: "200%" },
      children: [{ tag: "stop", attrs: { offset: 0.5, "stop-color": "#123456" } }],
    },
    {
      tag: "filter",
      attrs: {
        id: "shadow",
        x: "-50%",
        y: "-50%",
        width: "200%",
        height: "200%",
      },
    },
    {
      tag: "rect",
      attrs: { x: 1, y: 2, width: 3, height: 4, filter: "url(#shadow)" },
    },
  ]);
});

test("vector surface converts Burst datasets into private keys and semantic hits", () => {
  const surface = createVectorSurface();
  const object = surface.el("text", {});
  object.dataset.id = "42";
  object.textContent = "Burst";
  const handle = surface.el("rect", {});
  handle.dataset.handle = "se";
  const rotate = surface.el("circle", {});
  rotate.dataset.rotate = "1";
  const anchor = surface.el("rect", {});
  anchor.dataset.anchor = "3";
  const control = surface.el("circle", {});
  control.dataset.hpt = "2:1";
  surface.content.replaceChildren(object);
  surface.overlay.replaceChildren(handle, rotate, anchor, control);

  expect(surface.content.nodes[0]).toMatchObject({ tag: "text", key: "42", text: "Burst" });
  expect(surface.overlay.nodes.map((node) => node.hit)).toEqual([
    { key: "se", kind: "handle" },
    { key: "rotate", kind: "rotate" },
    { key: "3", kind: "anchor", anchor: 3 },
    { key: "2:1", kind: "control", hpt: { index: 2, which: 1 } },
  ]);
});
