import { checkboxFixture } from "../../../sdk/gui/internal/fixtures/checkbox.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";

export async function mountCheckboxFixture() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:120px;height:48px;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const fixture = checkboxFixture();
  environment.mount(fixture.root);
  await environment.services.fonts.ready(["ui"]);
  let cancel = false;
  fixture.bare.onClick(() => (cancel ? { type: "prevent-default" } : { type: "ignored" }));
  return {
    ...fixture,
    states: () =>
      [fixture.bare, fixture.label].map((widget) => ({
        checked: widget.isChecked(),
        semantic: widget.state.semantics.checked,
      })),
    /** @param {boolean} value */
    cancel(value) {
      cancel = value;
    },
    geometry: () =>
      [fixture.bare, fixture.label].map((widget) => {
        const rect = widget.rect(),
          parent = fixture.root.rect();
        return {
          left: rect.left - parent.left,
          top: rect.top - parent.top,
          width: rect.width,
          height: rect.height,
        };
      }),
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}
