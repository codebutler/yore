import { Icon } from "../../../sdk/gui/internal/widgets/icon.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";

export async function mountBadgeGlyph(shared = false) {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:16px;top:16px;width:48px;height:48px;padding:4px;background:white;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const raster = document.createElement("canvas");
  raster.width = raster.height = 28;
  raster.getContext("2d").fillStyle = "red";
  raster.getContext("2d").fillRect(0, 0, 28, 28);
  environment.mount(
    new Icon(shared ? { fileImg: raster.toDataURL() } : null, {
      box: 28,
      icon: 24,
      isAlias: !shared,
      isShared: true,
      isSyncing: !shared,
    }),
  );
  try {
    const glyph = host.querySelector(".yore-glyph");
    const style = getComputedStyle(glyph, "::after");
    const source = new Image();
    source.src = (shared ? style.maskImage : style.backgroundImage).slice(5, -2);
    await source.decode();
    if (shared) await host.querySelector("img").decode();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  } catch (error) {
    environment.dispose();
    host.remove();
    throw error;
  }
  return {
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

export async function mountRasterGlyph(kind) {
  const source = document.createElement("canvas");
  source.width = 4;
  source.height = 2;
  const context = source.getContext("2d");
  ["red", "lime", "blue", "yellow"].forEach((color, x) => {
    context.fillStyle = color;
    context.fillRect(x, 0, 1, 2);
  });
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:8px;height:8px;background:white;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const glyph = new Icon({ [kind]: source.toDataURL() }, { box: 8, icon: 2 });
  environment.mount(glyph);
  try {
    await host.querySelector("img").decode();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  } catch (error) {
    environment.dispose();
    host.remove();
    throw error;
  }
  return {
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}
