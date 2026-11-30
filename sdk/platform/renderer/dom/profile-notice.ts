import { bootCurtainStyle } from "./boot-progress.js";

export function showProfileNotice(title = "Yore is open in another tab") {
  const panel = document.createElement("section");
  Object.assign(panel.style, bootCurtainStyle(), {
    zIndex: "2147483647",
    flexDirection: "column",
    gap: "1em",
    fontFamily: "system-ui",
    color: "var(--fg, CanvasText)",
    backgroundColor: "var(--bg-window, Canvas)",
  });
  const heading = document.createElement("h1");
  heading.textContent = title;
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  const button = document.createElement("button");
  button.textContent = "Use this tab instead";
  panel.append(heading, button, status);
  const covered = [...document.body.children].filter(
    (element): element is HTMLElement => element instanceof HTMLElement && !element.inert,
  );
  for (const element of covered) element.inert = true;
  document.body.append(panel);
  button.focus();
  return {
    onRequest(action: () => void) {
      button.onclick = action;
    },
    title(text: string) {
      heading.textContent = text;
    },
    wait(message: string) {
      button.disabled = true;
      status.textContent = message;
    },
    retry(message: string) {
      button.disabled = false;
      status.textContent = message;
    },
    close() {
      panel.remove();
      for (const element of covered) element.inert = false;
    },
  };
}
