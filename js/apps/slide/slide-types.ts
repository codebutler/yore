// DOM-free structural types for Slide's persisted stack model.

export type SlideLink =
  | { kind: "rel"; dir: string }
  | { kind: "card"; index: number }
  | { kind: "url"; url: string }
  | { kind: "file"; path: string }
  | { kind: "script"; src: string };

export interface SlideObj {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  content?: string;
  rich?: unknown;
  label?: string;
  src?: string;
  link?: SlideLink | null;
  shape?: string;
  stroke?: string;
  strokeWidth?: number;
  fill?: string;
}

export interface SlideCard {
  id?: string;
  objects: SlideObj[];
  bgId?: string;
  paint?: string;
  transition?: string;
}

export interface SlideBackground {
  id: string;
  objects: SlideObj[];
  paint?: string;
}

export interface SlideStack {
  version?: number;
  cards: SlideCard[];
  backgrounds: SlideBackground[];
  current: number;
  width: number;
  height: number;
}
