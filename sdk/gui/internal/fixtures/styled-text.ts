// Styled text on both renderers: the same retained tree mounts into a DOM
// host and a canvas host (scripts/e2e/fixtures/styled-text.html) so the two
// realizations can be compared side by side.

import { Box } from "../widgets/box.ts";
import { Text } from "../widgets/text.ts";
import { Color } from "../../../std/color.ts";
import { icon, markdown, run } from "../../styled-text.ts";

export function styledTextFixture() {
  const links: string[] = [];
  const root = new Box()
    .flow("column")
    .w(300)
    .gap(8)
    .p(10)
    .items("stretch")
    .background(Color.window)
    .foreground(Color.foreground);
  const status = new Text(
    "Saved ",
    run("report.txt").bold().underline(),
    " — ",
    run("3 warnings").color(Color.warning),
  );
  const nested = new Text(run("very ", run("important").underline(), " note").bold());
  const sizes = new Text(
    "Sizes ",
    run("big").size(1.6),
    " and ",
    run("small").size(0.7),
    " share a baseline",
  );
  const iconLine = new Text(
    icon("warning-diamond"),
    " Low disk space on ",
    run("Home").italic(),
    ".",
  );
  const link = new Text(
    "Open the ",
    run("problems list").link("fixture:problems").color(Color.accent).hover(run().underline()),
    " to fix them.",
  ).onLink((href) => links.push(href));
  const code = new Text(
    markdown("Run **`make`** then ~~wait~~ read the [docs](fixture:docs)."),
  ).onLink((href) => links.push(href));
  const math = new Text("E = mc", run("2").baseline("super"), ", H", run("2").baseline("sub"), "O");
  const wrapped = new Text(
    "A longer paragraph whose ",
    run("styled words wrap").bold().color(Color.danger),
    " across lines like any other text, and whose alignment is the widget's.",
  ).textAlign("justify");
  root.children([status, nested, sizes, iconLine, link, code, math, wrapped]);
  return { root, links, labels: { status, nested, sizes, iconLine, link, code, math, wrapped } };
}
