import { imageSizingCases } from "../../../sdk/gui/internal/fixtures/image-sizing.ts";
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";

export async function runImageSizingContract() {
  const source = document.createElement("canvas");
  source.width = 4;
  source.height = 2;
  source.getContext("2d").fillRect(0, 0, 4, 2);
  const host = document.createElement("div");
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  try {
    const cases = imageSizingCases(source.toDataURL());
    const ready = cases.map(
      ({ image }) =>
        new Promise((resolve, reject) => {
          image.onLoad(resolve);
          image.onError(() => {
            reject(new Error("Fixture image failed to load"));
          });
        }),
    );
    for (const { image } of cases)
      environment.mount(new Box().flow("column").w(8).h(8).items("start").child(image));
    await Promise.all(ready);
    return cases.map(({ name, image, width, height }) => {
      const actual = image.rect();
      if (actual.width !== width || actual.height !== height)
        throw new Error(
          `${name}: ${String(actual.width)}x${String(actual.height)}, expected ${String(width)}x${String(height)}`,
        );
      return { name, width: actual.width, height: actual.height };
    });
  } finally {
    environment.dispose();
    host.remove();
  }
}
