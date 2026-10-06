// Syntax/priority comparison only; this is not a CSS computed-style engine.
import { parseRichStyle, richSpecifiedValue } from "../../sdk/platform/renderer/rich-text-style.ts";

export function probeRichTextStyle() {
  const fixtures = [
    ["font-weight", "font-weight:700;font-weight:normal"],
    ["font-weight", "font-weight:400!important;font-weight:700"],
    ["font-weight", "font-weight:700!important;font-weight:500!important"],
    ["font-weight", "font-weight:700;font-weight:nope"],
    ["font-weight", "font-weight:700;font-weight:0"],
    ["font-weight", "font-weight:700;font-weight:1001"],
    ["font-weight", "font-weight:b\\6fld"],
    ["font-weight", "FONT-WEIGHT:BOLD"],
    ["font-weight", "font-weight:1.5"],
    ["font-style", "font-style:italic;font-style:oblique 91deg"],
    ["font-style", "font-style:oblique 90deg"],
    ["font-style", "font-style:oblique -90deg"],
    ["font-style", "font-style:oblique 100grad"],
    ["font-style", "font-style:oblique 0.25turn"],
    ["font-style", "font-style:italic !bogus"],
    ["font-style", "f\\6f nt-style:italic"],
    ["font-family", 'font-family:"A;B:C";broken;font-family:"D E"'],
    ["font-family", 'font-family:"A;B:C"'],
    ["text-decoration-line", "text-decoration-line:underline line-through"],
    ["text-decoration-line", "text-decoration-line:underline;text-decoration-line:none"],
    ["vertical-align", "vertical-align:sub;vertical-align:super"],
    ["font-weight", "font-weight:700;/*font-weight:400*/"],
  ];
  const failures = [];
  for (const [property, source] of fixtures) {
    const browser = document.createElement("span").style;
    browser.cssText = source;
    const result = richSpecifiedValue(parseRichStyle(source), property);
    const shared = document.createElement("span").style;
    if (result.kind === "value")
      shared.setProperty(
        property,
        result.declaration.value,
        result.declaration.important ? "important" : "",
      );
    if (
      result.kind === "unresolved" ||
      shared.getPropertyValue(property) !== browser.getPropertyValue(property) ||
      shared.getPropertyPriority(property) !== browser.getPropertyPriority(property)
    )
      failures.push({ property, source, result, browser: browser.cssText, shared: shared.cssText });
  }
  return { checks: fixtures.length, failureCount: failures.length, failures };
}
