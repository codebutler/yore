// The Snow Leopard programs the hub offers: Apple's own applications from the
// 10.6.7 system, launched by path inside the guest. Only programs verified to
// reach their windows and take input are listed.

export interface GuestApp {
  readonly id: string;
  readonly name: string;
  /** The executable inside the guest system. */
  readonly path: string;
  readonly description: string;
  /** The program's icon, extracted from its bundle (apps/champagne/icons/). */
  readonly icon: string;
}

const bundle = (name: string): string => `/Applications/${name}.app/Contents/MacOS/${name}`;
const icon = (name: string): string => new URL(`./icons/${name}.png`, import.meta.url).href;

export const GUEST_APPS: readonly GuestApp[] = [
  {
    id: "textedit",
    name: "TextEdit",
    path: bundle("TextEdit"),
    description: "Rich text and plain text documents.",
    icon: icon("TextEdit"),
  },
  {
    id: "calculator",
    name: "Calculator",
    path: bundle("Calculator"),
    description: "Basic, scientific and programmer calculations.",
    icon: icon("Calculator"),
  },
  {
    id: "stickies",
    name: "Stickies",
    path: bundle("Stickies"),
    description: "Notes that stay on the desktop.",
    icon: icon("Stickies"),
  },
];
