// Plain JavaScript: visible while the service worker and TypeScript graph load.
// The DOM boot presentation adopts this same surface once the runtime is ready.
export async function showEarlyBootProgress(label) {
  if (!document.body) {
    await new Promise((resolve) =>
      document.addEventListener("DOMContentLoaded", resolve, { once: true }),
    );
  }
  let host = document.getElementById("yore-boot");
  if (!host) {
    host = document.createElement("div");
    host.id = "yore-boot";
    host.className = "boot-curtain visible";
    const readout = document.createElement("div");
    readout.className = "boot-readout";
    const title = document.createElement("div");
    title.className = "boot-readout-title";
    title.textContent = "YoreOS";
    const status = document.createElement("div");
    status.className = "boot-readout-label";
    status.setAttribute("role", "status");
    const progress = document.createElement("progress");
    progress.setAttribute("aria-label", "Boot progress");
    readout.append(title, progress, status);
    host.append(readout);
    document.body.append(host);
  }
  host.querySelector(".boot-readout-label").textContent = label;
}
