import { progressFixture } from "../../../sdk/gui/internal/fixtures/progress.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";

export function mountProgressFixture() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:160px;height:80px;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const fixture = progressFixture();
  environment.mount(fixture.root);
  return {
    ...fixture,
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}
