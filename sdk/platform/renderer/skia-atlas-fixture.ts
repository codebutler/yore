/** Test support: an icon atlas once its snapshot is taken, which a quiet
 *  timer does between frames. */
export function taken<T extends { snapshot(): unknown } | null | undefined>(page: T): T {
  page?.snapshot();
  return page;
}
