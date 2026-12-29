// What `yore-netd` and the process that draws one file (drawer.ts) say to each
// other.

/** The first line of what the process is given; the file's bytes follow. */
export interface DrawingQuestion {
  readonly kind: "image" | "pdf" | "text";
  /** The text is a Page document's. */
  readonly page: boolean;
  /** The square the picture is to fit. */
  readonly px: number;
}

/** What it says before the picture: it can be asked, and it draws. */
export const [READY, BEGUN] = [1, 2] as const;
