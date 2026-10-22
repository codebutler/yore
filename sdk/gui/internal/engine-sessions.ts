// Engines that run on an ordinary Canvas. The composition root registers a
// session factory per engine identity; an EngineSurface of that identity then
// composes a Canvas and starts the session in it, so the engine draws on every
// renderer and host through the shared worker-canvas path. An identity with no
// session cannot load: the surface reports it.
import type { EngineSurfaceLoad } from "../../platform/renderer/engine-surface-contract.ts";
import type {
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  WebViewMessage,
  WebViewSandbox,
} from "../../platform/renderer/types.ts";
import type { Canvas } from "./widgets/canvas.ts";
import type { Window } from "./widgets/window.ts";

/** What a running engine reports to its surface. */
export interface EngineSessionEvents {
  /** "Loading…", "Ready", "Error: …". */
  status(message: string): void;
  /** The engine's page or window title changed. */
  title(title: string): void;
  /** Covers the engine with a message ("Loading…"), or uncovers it (null).
   *  Only a session that `ownsStatus` uses it. */
  overlay(message: string | null): void;
  /** The engine's page moved (a browser engine). */
  location(location: EngineSurfaceLocation, change: EngineSurfaceLocationChange): void;
  /** The page asked for a new window with this address (a browser engine). */
  newWindow(url: string): void;
  /** A browser engine's page or engine diagnostic output. */
  console?(level: "log" | "error", text: string): void;
}

/** Where a session draws besides its canvas. */
export interface EngineSessionStage {
  /** A transparent canvas over the engine's (a HUD drawn apart from the
   *  game's picture): the surface's size, and never the input target. */
  layer(): Canvas;
  /** The window the surface is in now (its dialogs and menus belong to it). */
  owner(): Window | null;
}

/** A running engine. */
export interface EngineSession {
  /** Stops the engine and releases everything it holds. */
  dispose(): Promise<void>;
  /** Starts the current content again, where the engine supports it. */
  reload?(): void;
  /** Opens another address (an engine that navigates). */
  load?(options: EngineSurfaceLoad): void;
  /** Goes back or forward a page (an engine that navigates). */
  back?(): void;
  forward?(): void;
  /** Evaluate an expression in the current page, if the engine supports it. */
  evaluate?(js: string): Promise<string>;
  /** The surface was hidden or shown again; a parked engine stops drawing. */
  park?(parked: boolean): void;
  /** The session reports its own loading status and overlay, so the surface
   *  does not announce "Ready" when it starts. */
  readonly ownsStatus?: boolean;
}

/** Starts one engine identity in a Canvas. */
export interface EngineSessionFactory {
  /** The engine's name for people ("DOOM"). */
  readonly label: string;
  /** Starts the engine; resolves once it is showing content. */
  start(
    canvas: Canvas,
    load: EngineSurfaceLoad,
    events: EngineSessionEvents,
    signal: AbortSignal,
    stage: EngineSessionStage,
  ): Promise<EngineSession>;
}

const factories = new Map<string, EngineSessionFactory>();

/** Register `kind`'s session factory (the shell does, once per engine). */
export function provideEngineSession(kind: string, factory: EngineSessionFactory): () => void {
  if (!kind) throw new Error("engine session: identity required");
  if (factories.has(kind)) throw new Error(`engine session: ${kind} is already registered`);
  factories.set(kind, factory);
  return () => {
    if (factories.get(kind) === factory) factories.delete(kind);
  };
}

/** The session factory for `kind`, when the engine runs on a Canvas. */
export function engineSessionFactory(kind: string): EngineSessionFactory | undefined {
  return factories.get(kind);
}

/** What a web-content session shows: an address, or an HTML document given
 *  as text, each under the WebView's sandbox (absent: not sandboxed). */
export type WebContentPage =
  | { readonly url: string; readonly sandbox?: WebViewSandbox }
  | {
      readonly document: string;
      readonly sandbox?: WebViewSandbox;
      readonly desktopChrome?: boolean;
    };

/** What a web-content session reports to its WebView. */
export interface WebContentEvents {
  /** Covers the page with a message ("Loading…", "Error: …"), or uncovers it. */
  overlay(message: string | null): void;
  /** A page finished loading. */
  loaded(): void;
  /** A link in the page was followed (its href as written). */
  link(href: string): void;
  /** A form in the page was submitted. */
  form(verb: "GET" | "POST", fields: Readonly<Record<string, string>>, action: string): void;
  /** The page posted a message to its embedder. */
  message(message: WebViewMessage): void;
}

/** A running web-content engine behind one WebView. */
export interface WebContentSession {
  /** Shows another page. */
  show(page: WebContentPage): void;
  /** Posts a message to the page (same origin only, as the DOM's iframe). */
  postMessage(message: WebViewMessage): void;
  /** The view was hidden or shown again; a parked engine stops drawing. */
  park(parked: boolean): void;
  dispose(): Promise<void>;
}

/** Starts the web engine a WebView uses where its renderer has none of its own
 *  (Skia): the desktop registers one, drawing on a Canvas. */
export interface WebContentSessionFactory {
  /** The engine's name for people ("Gecko"). */
  readonly label: string;
  start(
    canvas: Canvas,
    page: WebContentPage,
    events: WebContentEvents,
    signal: AbortSignal,
    stage: EngineSessionStage,
  ): Promise<WebContentSession>;
}

let webContent: WebContentSessionFactory | null = null;

/** Register the web-content engine (the shell does, once). */
export function provideWebContentSession(factory: WebContentSessionFactory): () => void {
  if (webContent) throw new Error("web content: an engine is already registered");
  webContent = factory;
  return () => {
    if (webContent === factory) webContent = null;
  };
}

/** The registered web-content engine, if any. */
export function webContentSessionFactory(): WebContentSessionFactory | null {
  return webContent;
}
