import {
  parse,
  matchProperty,
  decodeIdentifier,
  encodeIdentifier,
  walk,
} from "../../../vendor/css-parser/css-parser.mjs";
import type { RgbColor } from "./types.ts";
interface Node {
  type: string;
  name?: string;
  value?: string;
  unit?: string;
  children?: { forEach(fn: (node: Node) => void): void };
}
const list = (node: Node) => {
  const result: Node[] = [];
  node.children?.forEach((child) => result.push(child));
  return result;
};
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const scalar = (node: Node, percent: number): number => {
  if (node.type !== "Number" && node.type !== "Percentage")
    throw new Error("Unresolved color channel");
  const value = Number(node.value);
  if (!Number.isFinite(value)) throw new Error("Non-finite color channel");
  return node.type === "Percentage" ? (value * percent) / 100 : value;
};
/** Concrete authored sRGB colors. Theme/currentColor and deferred expressions
 * need inherited host context and are deliberately not guessed here. */
export function richCssColor(
  value: string,
  named: (name: string) => RgbColor | null = () => null,
): RgbColor {
  const ast = parse(value, { context: "value" }) as Node;
  walk(ast, (node: Node) => {
    if ((node.type === "Identifier" || node.type === "Function") && node.name)
      node.name = encodeIdentifier(decodeIdentifier(node.name));
    if (node.type === "Dimension" && node.unit)
      node.unit = encodeIdentifier(decodeIdentifier(node.unit));
  });
  if (matchProperty("color", ast).error) throw new Error(`Invalid CSS color: ${value}`);
  const nodes = list(ast);
  if (nodes.length !== 1) throw new Error(`Unresolved CSS color: ${value}`);
  const node = nodes[0];
  const result = (rgb: readonly number[], opacity = 1): RgbColor =>
    Object.freeze({
      rgb: Object.freeze(rgb.map((n) => clamp(n, 0, 255))) as readonly [number, number, number],
      opacity: clamp(opacity, 0, 1),
    });
  if (node.type === "Hash") {
    let hex = node.value!;
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join("");
    return result(
      [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)),
      hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    );
  }
  const name = decodeIdentifier(node.name ?? "").toLowerCase();
  if (node.type === "Identifier") {
    if (name === "transparent") return result([0, 0, 0], 0);
    if (name === "rebeccapurple") return result([102, 51, 153]);
    const color = named(name);
    if (color) return color;
  }
  if (node.type === "Function" && ["rgb", "rgba", "hsl", "hsla"].includes(name)) {
    const channels = list(node).filter((child) => child.type !== "Operator");
    if (channels.length !== 3 && channels.length !== 4)
      throw new Error(`Unresolved CSS color: ${value}`);
    const alpha = channels[3] ? scalar(channels[3], 1) : 1;
    if (name.startsWith("rgb"))
      return result(
        channels.slice(0, 3).map((channel) => scalar(channel, 255)),
        alpha,
      );
    const hue = channels[0];
    let angle: number;
    if (hue.type === "Number") angle = scalar(hue, 1);
    else if (hue.type === "Dimension") {
      const factor = (
        { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 } as Record<string, number>
      )[decodeIdentifier(hue.unit!).toLowerCase()];
      if (factor === undefined) throw new Error("Unresolved hue unit");
      angle = Number(hue.value) * factor;
    } else throw new Error("Unresolved hue channel");
    if (!Number.isFinite(angle)) throw new Error("Non-finite hue");
    const h = (((angle % 360) + 360) % 360) / 30,
      s = clamp(scalar(channels[1], 100), 0, 100) / 100,
      l = clamp(scalar(channels[2], 100), 0, 100) / 100;
    const a = s * Math.min(l, 1 - l);
    const channel = (n: number) => {
      const k = (n + h) % 12;
      return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };
    return result([channel(0), channel(8), channel(4)], alpha);
  }
  throw new Error(`Unresolved CSS color: ${value}`);
}
