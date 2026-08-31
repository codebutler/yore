// Retained tabs value contract (#950).

import type { RetainedNode } from "../retained.ts";

export interface RTabOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly trailing?: RetainedNode;
}

export interface RTabsOptions {
  readonly variant?: "subtle";
  /** Source-compatible spelling from the original public Tabs API. */
  readonly subtle?: boolean;
}
