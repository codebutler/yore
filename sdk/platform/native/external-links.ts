import type { UiEnvironmentServices } from "../ui-environment.ts";

export type ExternalLinkLauncher = (
  executable: string,
  args: readonly string[],
  complete: (error: Error | null) => void,
) => void;

/** Each platform's program that opens a URL in the user's own browser. */
const OPENERS: Readonly<Record<string, string>> = {
  darwin: "/usr/bin/open",
  linux: "/usr/bin/xdg-open",
};

/** Native URL opening is an OS action; the app's renderer stays in its native peer. */
export function createNativeExternalLinks(options: {
  readonly reportError: (error: unknown) => void;
  readonly launch: ExternalLinkLauncher;
  readonly platform: string;
}): UiEnvironmentServices["links"] {
  const opener = Object.hasOwn(OPENERS, options.platform) ? OPENERS[options.platform] : undefined;
  if (opener === undefined)
    throw new Error("Native external links are unavailable on this platform");
  return {
    open(href) {
      const url = new URL(href);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw new Error(`Unsupported external link scheme: ${url.protocol}`);
      try {
        options.launch(opener, [url.href], (error) => {
          if (error) options.reportError(error);
        });
      } catch (error) {
        options.reportError(error);
      }
    },
  };
}
