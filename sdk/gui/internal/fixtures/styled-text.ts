// Styled text on both renderers: the same retained tree mounts into a DOM
// host and a canvas host (scripts/e2e/fixtures/styled-text.html) so the two
// realizations can be compared side by side.

import { Column } from "../widgets/column.ts";
import { Label } from "../widgets/label.ts";
import { Color } from "../../../std/color.ts";
import { icon, markdown, run } from "../../styled-text.ts";

export function styledTextFixture() {
  const links: string[] = [];
  const root = new Column()
    .w(300)
    .gap(8)
    .p(10)
    .items("stretch")
    .bg({ token: "window" })
    .color({ token: "foreground", opacity: 1 });
  const status = new Label(
    "Saved ",
    run("report.txt").bold().underline(),
    " — ",
    run("3 warnings").color(Color.warning),
  );
  const nested = new Label(run("very ", run("important").underline(), " note").bold());
  const sizes = new Label(
    "Sizes ",
    run("big").size(1.6),
    " and ",
    run("small").size(0.7),
    " share a baseline",
  );
  const iconLine = new Label(
    icon("warning-diamond"),
    " Low disk space on ",
    run("Home").italic(),
    ".",
  );
  const link = new Label(
    "Open the ",
    run("problems list")
      .link("fixture:problems")
      .color(Color.accent)
      .hover((s) => s.underline()),
    " to fix them.",
  ).onLink((href) => links.push(href));
  const code = new Label(
    markdown("Run **`make`** then ~~wait~~ read the [docs](fixture:docs)."),
  ).onLink((href) => links.push(href));
  const math = new Label(
    "E = mc",
    run("2").baseline("super"),
    ", H",
    run("2").baseline("sub"),
    "O",
  );
  const wrapped = new Label(
    "A longer paragraph whose ",
    run("styled words wrap").bold().color(Color.danger),
    " across lines like any other text, and whose alignment is the widget's.",
  ).textAlign("justify");
  root.children([status, nested, sizes, iconLine, link, code, math, wrapped]);
  return { root, links, labels: { status, nested, sizes, iconLine, link, code, math, wrapped } };
}
