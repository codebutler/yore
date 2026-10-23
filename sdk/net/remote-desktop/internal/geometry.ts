/** Map a pointer in a contained image to the host's logical desktop. */
export function remotePoint(
  x: number,
  y: number,
  box: { left: number; top: number; width: number; height: number },
  image: { width: number; height: number; logicalWidth: number; logicalHeight: number },
  allowOutside = false,
): { x: number; y: number } | null {
  if (
    ![
      x,
      y,
      box.left,
      box.top,
      box.width,
      box.height,
      image.width,
      image.height,
      image.logicalWidth,
      image.logicalHeight,
    ].every(Number.isFinite) ||
    box.width <= 0 ||
    box.height <= 0 ||
    image.width <= 0 ||
    image.height <= 0
  )
    return null;
  const scale = Math.min(box.width / image.width, box.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const left = box.left + (box.width - width) / 2;
  const top = box.top + (box.height - height) / 2;
  if (!allowOutside && (x < left || y < top || x >= left + width || y >= top + height)) return null;
  return {
    x: Math.max(-8192, Math.min(8192, ((x - left) / width) * image.logicalWidth)),
    y: Math.max(-8192, Math.min(8192, ((y - top) / height) * image.logicalHeight)),
  };
}
