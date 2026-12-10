import type {
  AppCatalogContext,
  AppFactoryContext,
  AppProcessScope,
  AppUrlIntentResult,
} from "./app-registry-types.ts";
import type { AppRuntimeOptions } from "./app-runtime.ts";
import { AppRuntimeStaleOperationError, createAppRuntime } from "./app-runtime.ts";
import { createAppWindowContext, type AppWindowContextDependencies } from "./app-window-context.ts";
import type { UiEnvironmentServices } from "../../../platform/ui-environment.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";
import type { Program } from "../../program/internal/program.ts";

export const APP_CONTENT_MAX_PATH_CODE_UNITS = 512;
/** Limit applied after the asset reader returns. The reader owns and may have
 * already allocated its complete Uint8Array before this boundary validates it. */
export const APP_CONTENT_MAX_TEXT_BYTES = 256 * 1024;
export const APP_HTTP_URL_MAX_CODE_UNITS = 4_096;

export class AppContentPathError extends Error {
  constructor(readonly path: string) {
    super(`Invalid application content path: ${path}`);
    this.name = "AppContentPathError";
  }
}

export class AppContentTooLargeError extends Error {
  constructor(
    readonly path: string,
    readonly byteLength: number,
  ) {
    super(`Application content exceeds ${String(APP_CONTENT_MAX_TEXT_BYTES)} bytes: ${path}`);
    this.name = "AppContentTooLargeError";
  }
}

export class AppContentEncodingError extends Error {
  constructor(
    readonly path: string,
    options?: ErrorOptions,
  ) {
    super(`Application content is not valid UTF-8: ${path}`, options);
    this.name = "AppContentEncodingError";
  }
}

export class AppUrlIntentContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppUrlIntentContractError";
  }
}

export interface DesktopAppContextServices {
  readonly assets: Pick<UiEnvironmentServices["assets"], "read">;
  readonly openHttp: (url: string) => AppUrlIntentResult | PromiseLike<AppUrlIntentResult>;
  readonly onSuspend?: (callback: () => void) => () => void;
}

export interface DesktopAppRuntimeOptions extends Omit<AppRuntimeOptions, "createFactoryContext"> {
  readonly appWindows: AppWindowContextDependencies;
  readonly appContext: DesktopAppContextServices;
  /** Instance-owned application operations. init/dispose remain with the
   * browser or native desktop composition. */
  readonly vfs: AppVfs;
}

function createProcessVfs(scope: AppProcessScope, source: AppVfs): AppVfs {
  if ("init" in source || "dispose" in source) {
    throw new TypeError("App VFS must physically omit init and dispose");
  }
  const assertCurrent = () => {
    if (!scope.current()) throw new AppRuntimeStaleOperationError(scope.appId);
  };
  const projected = Object.create(null) as Record<string, (...args: unknown[]) => unknown>;
  for (const [name, operation] of Object.entries(source)) {
    if (typeof operation !== "function") {
      throw new TypeError(`App VFS operation is not callable: ${name}`);
    }
    projected[name] = (...args: unknown[]) => {
      assertCurrent();
      const result = Reflect.apply(operation, source, args) as unknown;
      if (!result || typeof (result as PromiseLike<unknown>).then !== "function") {
        assertCurrent();
        return result;
      }
      return Promise.resolve(result).then(
        (value) => {
          assertCurrent();
          return value;
        },
        (error: unknown) => {
          // Underlying storage errors, including falsey rejection values,
          // retain exact identity. Staleness is only substituted for a value
          // that would otherwise escape a retired process.
          throw error;
        },
      );
    };
  }
  const processWatch: AppVfs["watch"] = (path, listener, options) => {
    assertCurrent();
    const watch = source.watch(
      path,
      (event) => {
        if (scope.current()) listener(event);
      },
      options,
    );
    try {
      scope.own(() => {
        watch.cancel();
      });
    } catch (error) {
      watch.cancel();
      throw error;
    }
    return watch;
  };
  projected.watch = processWatch as (...args: unknown[]) => unknown;
  return Object.freeze(projected) as AppVfs;
}

function validateContentPath(path: string): string {
  const segments = path.split("/");
  const hasControlCharacter = Array.from(path).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
  if (
    path.length === 0 ||
    path.length > APP_CONTENT_MAX_PATH_CODE_UNITS ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("%") ||
    path.includes(":") ||
    hasControlCharacter ||
    segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")
  ) {
    throw new AppContentPathError(path);
  }
  return path;
}

function validateHttpUrl(value: string): string {
  if (value.length === 0 || value.length > APP_HTTP_URL_MAX_CODE_UNITS) {
    throw new AppUrlIntentContractError("HTTP URL length is outside the supported range");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new AppUrlIntentContractError(`Invalid HTTP URL: ${String(cause)}`);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username.length > 0 ||
    url.password.length > 0
  ) {
    throw new AppUrlIntentContractError("Only credential-free HTTP(S) URLs are supported");
  }
  return url.href;
}

function copyUrlIntentResult(value: unknown): AppUrlIntentResult {
  if (!value || typeof value !== "object")
    throw new AppUrlIntentContractError("URL intent callback returned an unsupported result");
  const result = value as { disposition?: unknown; target?: unknown; reason?: unknown };
  if (result.disposition === "opened" && result.target === "in-process-content") {
    return Object.freeze({ disposition: "opened", target: "in-process-content" });
  }
  if (result.disposition === "delegated" && result.target === "external-os") {
    return Object.freeze({ disposition: "delegated", target: "external-os" });
  }
  if (
    result.disposition === "unavailable" &&
    (result.reason === "web-content-unavailable" || result.reason === "policy-denied")
  ) {
    return Object.freeze({ disposition: "unavailable", reason: result.reason });
  }
  throw new AppUrlIntentContractError("URL intent callback returned an unsupported result");
}

function createProcessContext(
  scope: AppProcessScope,
  catalog: AppCatalogContext,
  program: Program,
  windows: AppFactoryContext["windows"],
  services: DesktopAppContextServices,
  vfs: AppVfs,
): AppFactoryContext {
  const retired = new AbortController();
  scope.own(() => {
    retired.abort(new AppRuntimeStaleOperationError(scope.appId));
  });
  const assertCurrent = () => {
    if (!scope.current()) throw new AppRuntimeStaleOperationError(scope.appId);
  };
  return Object.freeze({
    appId: scope.appId,
    program,
    windows,
    vfs: createProcessVfs(scope, vfs),
    catalog,
    content: Object.freeze({
      readText: async (path: string, signal?: AbortSignal) => {
        assertCurrent();
        const safePath = validateContentPath(path);
        const combinedSignal = signal ? AbortSignal.any([signal, retired.signal]) : retired.signal;
        combinedSignal.throwIfAborted();
        let bytes: Uint8Array;
        try {
          bytes = await services.assets.read(safePath, combinedSignal);
        } catch (error) {
          assertCurrent();
          throw error;
        }
        assertCurrent();
        combinedSignal.throwIfAborted();
        if (!(bytes instanceof Uint8Array)) {
          throw new TypeError("Application asset reader returned a non-Uint8Array value");
        }
        if (bytes.byteLength > APP_CONTENT_MAX_TEXT_BYTES) {
          throw new AppContentTooLargeError(safePath, bytes.byteLength);
        }
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          assertCurrent();
          return text;
        } catch (cause) {
          if (cause instanceof AppRuntimeStaleOperationError) throw cause;
          throw new AppContentEncodingError(safePath, { cause });
        }
      },
    }),
    urls: Object.freeze({
      openHttp: async (value: string) => {
        assertCurrent();
        const url = validateHttpUrl(value);
        let result: AppUrlIntentResult;
        try {
          result = await services.openHttp(url);
        } catch (error) {
          assertCurrent();
          throw error;
        }
        assertCurrent();
        const copied = copyUrlIntentResult(result);
        assertCurrent();
        return copied;
      },
    }),
    lifecycle: Object.freeze({
      onSuspend: (callback: () => void) => {
        assertCurrent();
        let active = true;
        const disposeHost = services.onSuspend?.(() => {
          if (!active || !scope.current()) return;
          callback();
        });
        const retire = () => {
          if (!active) return;
          active = false;
          disposeHost?.();
        };
        let releaseOwnership: () => void;
        try {
          releaseOwnership = scope.own(retire);
        } catch (error) {
          retire();
          throw error;
        }
        return () => {
          if (!active) return;
          retire();
          releaseOwnership();
        };
      },
    }),
  });
}

/** Construct one application runtime after its concrete environment, mount
 * owner, and semantic window policy already exist. */
export function createDesktopAppRuntime(options: DesktopAppRuntimeOptions) {
  return createAppRuntime({
    catalog: options.catalog,
    events: options.events,
    scheduling: options.scheduling,
    windows: options.windows,
    loadDevelopmentHost: options.loadDevelopmentHost,
    readAsset: (path) => options.appContext.assets.read(path),
    ...(options.allowAppWorkers !== undefined ? { allowAppWorkers: options.allowAppWorkers } : {}),
    ...(options.missingApp ? { missingApp: options.missingApp } : {}),
    createFactoryContext: (scope, catalog, program) =>
      createProcessContext(
        scope,
        catalog,
        program,
        createAppWindowContext(scope, options.appWindows),
        options.appContext,
        options.vfs,
      ),
  });
}
