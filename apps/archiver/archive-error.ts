// Archive readers and storage providers can reject with foreign values.
// Preserve the former error?.message || fallback followed by native template
// interpolation, including getter receivers and conversion failures.
export function archiveErrorText(error: unknown, fallback: string): string {
  const message: unknown =
    error == null ? undefined : Reflect.get(new Object(error), "message", error);
  const detail: unknown = message || fallback;
  // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- Keep native diagnostic interpolation, including Symbol rejection.
  return `${detail}`;
}
