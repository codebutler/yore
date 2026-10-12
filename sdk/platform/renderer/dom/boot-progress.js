// Plain JavaScript: the same readout runs before and after TypeScript loads.
const SEGMENTS = 24;
const readouts = new WeakMap();

function div(className, text = "") {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = text;
  return element;
}

function createReadout(host) {
  const root = div("boot-readout");
  const bar = div("boot-readout-bar");
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Boot progress");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  const segments = Array.from({ length: SEGMENTS }, (_, index) => {
    const segment = document.createElement("span");
    segment.style.setProperty("--segment", String(index));
    bar.append(segment);
    return segment;
  });
  const pct = div("boot-readout-pct");
  const label = div("boot-readout-label");
  label.setAttribute("role", "status");
  root.append(
    div("boot-readout-ticks left"),
    div("boot-readout-ticks right"),
    div("boot-readout-title", "YoreOS"),
    bar,
    pct,
    label,
  );
  host.append(root);
  const readout = { root, bar, segments, pct, label };
  readouts.set(host, readout);
  return readout;
}

/** @param {HTMLElement} host
 * @param {{ label: string, fraction?: number }} progress */
export function updateBootReadout(host, progress) {
  const readout = readouts.get(host) ?? createReadout(host);
  const indeterminate = progress.fraction === undefined;
  const fraction = Math.max(0, Math.min(1, progress.fraction ?? 0));
  readout.bar.classList.toggle("indeterminate", indeterminate);
  if (indeterminate) readout.bar.removeAttribute("aria-valuenow");
  else readout.bar.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
  readout.segments.forEach((segment, index) =>
    segment.classList.toggle("on", !indeterminate && index < Math.round(fraction * SEGMENTS)),
  );
  // Reserve the percentage row in both modes so the title, bar and label stay put.
  readout.pct.textContent = indeterminate ? "\u00a0" : `${Math.round(fraction * 100)}%`;
  readout.pct.setAttribute("aria-hidden", String(indeterminate));
  readout.label.textContent = progress.label;
}

/** @param {HTMLElement} host */
export function clearBootReadout(host) {
  readouts.get(host)?.root.remove();
  readouts.delete(host);
}

export async function showEarlyBootProgress(label) {
  if (!document.body) {
    await new Promise((resolve) =>
      document.addEventListener("DOMContentLoaded", resolve, { once: true }),
    );
  }
  let host = document.getElementById("yore-boot");
  if (!host) {
    host = div("boot-curtain visible");
    host.id = "yore-boot";
    document.body.append(host);
  }
  updateBootReadout(host, { label });
}
