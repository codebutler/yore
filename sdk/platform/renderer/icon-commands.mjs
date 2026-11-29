// A tiny, versioned draw-command format shared by the service worker and Skia.
// 1 = fill an SVG path with the current color. More operations can be added
// without changing the file wrapper or duplicating artwork.
/** @param {string} source */
export function decodeIconCommands(source) {
  const lines = source.trim().split(/\r?\n/);
  if (lines[0] !== "YORE-ICON/1") throw new Error("Unsupported icon command version");
  const viewBox =
    /^viewBox: (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)$/.exec(
      lines.find((line) => line.startsWith("viewBox: ")) ?? "",
    );
  const data = /^data: ([A-Za-z0-9+/=]+)$/.exec(
    lines.find((line) => line.startsWith("data: ")) ?? "",
  );
  if (!viewBox || !data || Number(viewBox[3]) <= 0 || Number(viewBox[4]) <= 0)
    throw new Error("Invalid icon command header");
  const raw = atob(data[1]);
  const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
  const paths = [];
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset++];
    if (opcode !== 1 || offset + 2 > bytes.length) throw new Error("Invalid icon draw command");
    const length = (bytes[offset++] << 8) | bytes[offset++];
    if (!length || offset + length > bytes.length) throw new Error("Invalid icon path length");
    const path = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(offset, offset + length),
    );
    if (!/^[Mm]/.test(path)) throw new Error("Invalid icon path");
    paths.push(path);
    offset += length;
  }
  if (!paths.length) throw new Error("Empty icon command stream");
  return { viewBox: viewBox.slice(1).join(" "), paths };
}

/** Map the orthogonal Pro artwork directly onto the destination pixel grid.
 * @param {string} source
 * @param {number} xOffset
 * @param {number} yOffset
 * @param {number} scale
 * @param {number} pixelsPerUnitX
 * @param {number} pixelsPerUnitY
 */
function pixelAlignedPath(source, xOffset, yOffset, scale, pixelsPerUnitX, pixelsPerUnitY) {
  const tokens = source.match(/[MmHhVvZz]|-?(?:\d*\.\d+|\d+)/g);
  if (!tokens || source.replace(/[MmHhVvZz]|-?(?:\d*\.\d+|\d+)|[\s,]/g, "")) return null;
  const result = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let index = 0;
  let command = "";
  /** @param {number} value */
  const snapX = (value) => Math.round((xOffset + value * scale) * pixelsPerUnitX) / pixelsPerUnitX;
  /** @param {number} value */
  const snapY = (value) => Math.round((yOffset + value * scale) * pixelsPerUnitY) / pixelsPerUnitY;
  while (index < tokens.length) {
    if (/^[MmHhVvZz]$/.test(tokens[index])) command = tokens[index++];
    if (command === "Z" || command === "z") {
      result.push("Z");
      x = startX;
      y = startY;
      command = "";
      continue;
    }
    if (!command || index >= tokens.length) return null;
    const first = Number(tokens[index++]);
    if (!Number.isFinite(first)) return null;
    if (command === "M" || command === "m") {
      if (index >= tokens.length || /^[MmHhVvZz]$/.test(tokens[index])) return null;
      const second = Number(tokens[index++]);
      x = command === "m" ? x + first : first;
      y = command === "m" ? y + second : second;
      startX = x;
      startY = y;
      result.push(`M${String(snapX(x))} ${String(snapY(y))}`);
      command = "";
    } else if (command === "H" || command === "h") {
      x = command === "h" ? x + first : first;
      result.push(`L${String(snapX(x))} ${String(snapY(y))}`);
    } else if (command === "V" || command === "v") {
      y = command === "v" ? y + first : first;
      result.push(`L${String(snapX(x))} ${String(snapY(y))}`);
    } else {
      return null;
    }
  }
  return result.join("");
}

/** Draw packed artwork through the host canvas's path primitive.
 * @param {{viewBox:string, paths:readonly string[]}} commands
 * @param {{save():unknown, restore():unknown, translate(x:number,y:number):unknown, scale(x:number,y:number):unknown}} canvas
 * @param {{left:number,top:number,width:number,height:number}} box
 * @param {(source:string)=>void} fillPath
 * @param {number} pixelsPerUnitX
 * @param {number} pixelsPerUnitY
 */
export function paintIconCommands(
  commands,
  canvas,
  box,
  fillPath,
  pixelsPerUnitX = 0,
  pixelsPerUnitY = pixelsPerUnitX,
) {
  const [x, y, width, height] = commands.viewBox.split(" ").map(Number);
  const scale = Math.min(box.width / width, box.height / height);
  if (pixelsPerUnitX > 0 && pixelsPerUnitY > 0) {
    const xOffset = box.left + (box.width - width * scale) / 2 - x * scale;
    const yOffset = box.top + (box.height - height * scale) / 2 - y * scale;
    const paths = commands.paths.map((path) =>
      pixelAlignedPath(path, xOffset, yOffset, scale, pixelsPerUnitX, pixelsPerUnitY),
    );
    if (paths.every((path) => path !== null)) {
      for (const path of paths) fillPath(path);
      return;
    }
  }
  canvas.save();
  try {
    canvas.translate(
      box.left + (box.width - width * scale) / 2,
      box.top + (box.height - height * scale) / 2,
    );
    canvas.scale(scale, scale);
    canvas.translate(-x, -y);
    for (const path of commands.paths) fillPath(path);
  } finally {
    canvas.restore();
  }
}
