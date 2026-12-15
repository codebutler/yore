import type { buildBuddyListView } from "../../../apps/buzz/buddy-list-view.ts";
import type { UiMount } from "../../../sdk/platform/ui-environment.ts";
import type * as BuzzConsole from "../../../apps/buzz/scripts/console.ts";
import type * as WirePeerState from "../../../apps/wire/peer-state.ts";
import type { create as createInstaller } from "../../../apps/installer/index.ts";
import type { ensurePackage } from "../../../sdk/system/packages.ts";
import type { ImViewHandle } from "../../../apps/buzz/im-window-view.ts";
import type { MessageStyle } from "../../../sdk/net/chat/message.ts";
import type { ArchiverStore, PreviewState } from "../../../apps/archiver/store.ts";
import type { ArchiverViewHandle } from "../../../apps/archiver/view.ts";
import type { Signal } from "../../../sdk/std/signal.ts";
import type { qemuBackend } from "../../../apps/machines/backends/qemu.ts";
import type { createQgaClient } from "../../../apps/machines/guest-agent/qga.ts";
import type { buildDownloadView } from "../../../apps/machines/download-view.ts";
import type { ButlerSettingsHandle } from "../../../apps/butler/settings-view.ts";
import type { LifecycleProbe } from "../lib/gecko-lifecycle-types.ts";
import type { GeckoProbeEngine } from "../lib/gecko-probe-types.ts";
import type { createScriptPermissionGate } from "../../../sdk/system/scripting/internal/permissions.ts";
import type { openWithDialog } from "../../../shell/file-manager/open-with-dialog.ts";
import type { promptUplinkConsent } from "../../../sdk/system/vnet/internal/wan/consent.ts";
import type { pickRemoteServer } from "../../../apps/terminal/remote-picker.ts";
import type { FilerProbe } from "./filer-100k-probe.mjs";
import type { mountToolkitWindow } from "../../../sdk/system/windows/toolkit-app.ts";
import type { buildSheetView } from "../../../apps/sheet/view.ts";
import type { buildSlideView } from "../../../apps/slide/view.ts";
import type { buildViewerView } from "../../../apps/viewer/view.ts";
import type { BrowserInspection } from "../lib/browser-inspection.mjs";
import type * as MeshVnet from "../../../sdk/system/vnet.ts";
import type * as MeshAddress from "../../../sdk/system/vnet/internal/yore6-addr.ts";
import type * as MeshServices from "../../../sdk/system/vnet/internal/services.ts";
import type * as MeshReach from "../../../sdk/system/vnet/internal/reach-policy.ts";
import type * as MeshGuest from "./guest-tcp6.mjs";
import type * as MeshTransport from "../../../sdk/system/vnet/internal/overlay/transport.ts";
import type * as ScrollFixture from "./scroll-view.mjs";
import type * as RasterFixture from "./raster-glyph.mjs";
import type * as TransformFixture from "../../../sdk/gui/internal/fixtures/transforms.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import type * as CanvaskitTypes from "../../../vendor/canvaskit/canvaskit.cjs";
import type * as BrowserKeyboardCompositionTypes from "../../../sdk/platform/renderer/browser-keyboard-composition.ts";
import type * as KeyboardTypes from "../../../sdk/platform/keyboard.ts";
import type * as ToolkitTypes from "../../../sdk/gui/toolkit.ts";
import type * as SliderTypes from "./slider.mjs";
import type * as CheckboxTypes from "./checkbox.mjs";
import type * as RadioTypes from "./radio.mjs";
import type * as ProgressTypes from "./progress.mjs";
import type { DevHooks } from "../../../sdk/platform/dev-hooks.ts";
import type * as canvas from "./canvas-host.mjs";
import type * as retained from "./retained-dom-renderer.mjs";
import type * as toolkit from "../../../sdk/gui/toolkit.ts";
import type * as reactive from "../../../sdk/std/signal.ts";
import type { TestWidgetNode } from "../../../sdk/gui/internal/test-widget-node.ts";
import type { DomWidgetRenderer } from "../../../sdk/platform/renderer/dom/dom-renderer.ts";

export type SearchFieldKeySnapshot = Pick<
  Parameters<Parameters<toolkit.SearchField["onKeys"]>[0]>[0],
  | "key"
  | "code"
  | "keyCode"
  | "location"
  | "shift"
  | "alt"
  | "ctrl"
  | "meta"
  | "inText"
  | "composing"
>;

export interface CanvasKeyboardOwner {
  source: Window & {
    CanvasKitInit?: typeof CanvaskitTypes.default;
  };
  document: Document;
  keyboard: BrowserKeyboardCompositionTypes.BrowserKeyboardComposition;
  desktop: KeyboardTypes.KeyboardRegistrationPort;
  current(): boolean;
  dispose(): void;
}

export interface NativeRangeTrace {
  type: string;
  value: string;
  min: string;
  max: string;
  step: string;
  cancelable: boolean;
  defaultPrevented: boolean;
  isTrusted: boolean;
  key: string | null;
  repeat: boolean | null;
  shift: boolean;
  pointerId: number | null;
  capture: boolean | null;
  active: boolean;
  connected: boolean;
}
interface NativeRangeContract {
  reset(options?: {
    mode?: string;
    min?: number;
    max?: number;
    step?: number;
    value?: number;
  }): void;
  read(): {
    mode: string;
    value: string;
    min: string;
    max: string;
    step: string;
    active: boolean;
    connected: boolean;
    trace: NativeRangeTrace[];
    documentTrace: {
      type: string;
      targetIsInput: boolean;
      pointerId?: number;
      isTrusted: boolean;
      defaultPrevented: boolean;
      value: string;
      active: boolean;
      connected: boolean;
    }[];
  };
  bounds(): {
    x: number;
    y: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  removeReinsert(): void;
  setValue(value: string | number): void;
  dispose(): void;
}

type CanvasCalculator = Awaited<ReturnType<typeof canvas.mountCanvasCalculator>>;
type WithoutOwner<F> = F extends (owner: infer _Owner, ...args: infer Args) => infer Result
  ? (...args: Args) => Result
  : never;

/** The isolated canvas-host.html explicitly publishes this protocol. */
interface CanvasFixtureHost {
  current(): boolean;
  dispose(): void;
  mountCanvasCalculator: WithoutOwner<typeof canvas.mountCanvasCalculator>;
  mountCanvasSyncingGlyph: WithoutOwner<typeof canvas.mountCanvasSyncingGlyph>;
  mountCanvasSliderFixture: WithoutOwner<typeof canvas.mountCanvasSliderFixture>;
  mountCanvasProgressFixture: WithoutOwner<typeof canvas.mountCanvasProgressFixture>;
  runCanvasFocusContract: WithoutOwner<typeof canvas.runCanvasFocusContract>;
  mountCanvasCheckboxFixture: WithoutOwner<typeof canvas.mountCanvasCheckboxFixture>;
  mountCanvasRadioFixture: WithoutOwner<typeof canvas.mountCanvasRadioFixture>;
}

declare global {
  var lifecycleProbe: LifecycleProbe | undefined;
  var geckoProbeEngine: GeckoProbeEngine | undefined;
  var geckoProbePreviousEngine: GeckoProbeEngine | undefined;
  var geckoProbeParentEngine: GeckoProbeEngine | undefined;
  var geckoProbeEngines: GeckoProbeEngine[];
  var geckoProbeCallbacks: { name: string; values: readonly unknown[] }[] | undefined;
  var geckoProbeSockets: Record<string, unknown>[];
  var geckoProbeWheels: { x: unknown; y: unknown; mode: unknown }[];
  var geckoProbeStart: number;
  var geckoProbeInitMs: number;

  var __retainedOpenWith: ReturnType<typeof openWithDialog> | undefined;
  var __retainedWanConsent: ReturnType<typeof promptUplinkConsent> | undefined;
  var __retainedSelectListRemotePick: ReturnType<typeof pickRemoteServer> | undefined;
  var __mockLastDiskOverlaySize: number | undefined;

  interface Window extends Partial<DevHooks> {
    __buzzBuddyProof?: {
      calls: string[];
      entry: { win: toolkit.Window; view: ReturnType<typeof buildBuddyListView> } | null;
      close?: () => Promise<boolean>;
    };
    __retainedCanvasProof?: { mount: UiMount; root: toolkit.Box; canvas: toolkit.Canvas };
    __ui?: ReturnType<ReturnType<typeof createInstaller>["installerUI"]>;
    __begin?: Promise<{ signal: AbortSignal }>;
    __finish?: Promise<void>;
    __retainedParagraphModuleReady?: Promise<void>;
    __retainedParagraphDialogResult?: Promise<boolean>;
    __retainedParagraphDescription?: Element;
    __retainedMailBody?: HTMLTextAreaElement;
    __retainedWineSearch?: HTMLInputElement;
    __buzzConsoleProof?: typeof BuzzConsole;
    __wireBrowseProof?: { peerState: typeof WirePeerState };
    __retainedMachinesImagesRoot?: Element | ShadowRoot | null;
    __retainedMailComposeRoot?: Element | ShadowRoot | null;
    __retainedMailComposeSecondRoot?: Element | ShadowRoot | null;
    __retainedMachinesSettingsRoot?: Element | ShadowRoot | null;
    __retainedMachinesSettingsReopenRoot?: Element | ShadowRoot | null;
    __retainedWineRoot?: Element | ShadowRoot | null;
    __installerUi?: ReturnType<ReturnType<typeof createInstaller>["installerUI"]>;
    __installerBegin?: Promise<{ signal: AbortSignal }>;
    __installerComponents?: Promise<string[] | null>;
    __installerFinish?: Promise<void>;
    __retainedMachinesTile?: Element;
    __retainedMachinesSearch?: HTMLInputElement;
    __retainedMachinesRoot?: Element | ShadowRoot | null;
    __retainedMachinesManagerRoot?: Element | ShadowRoot | null;
    __retainedMachinesAlphaRow?: Element;
    __install?: ReturnType<typeof ensurePackage>;
    __buzzImProof?: {
      calls: {
        name: string;
        pubkey: string;
        text?: string;
        style?: MessageStyle;
        screenName?: string;
      }[];
      entry: { win: toolkit.Window; view: ImViewHandle } | null;
      close?: () => Promise<boolean>;
    };
    __buzzDialogsProof?: {
      calls: string[];
      entries: Partial<
        Record<string, { win: toolkit.Window; view: { root: toolkit.Window; dispose: () => void } }>
      >;
    };
    __archiverProof?: {
      store: ArchiverStore & { preview: Signal<PreviewState> };
      calls: string[];
      value: ArchiverViewHandle | undefined;
    };
    __retainedHelpRoot?: Element;
    __qemuHandle?: Awaited<ReturnType<typeof qemuBackend.boot>>;
    __qga?: ReturnType<typeof createQgaClient>;
    __qa?: {
      handle: Awaited<ReturnType<typeof qemuBackend.boot>>;
      stage: toolkit.Surface;
      qga: ReturnType<typeof createQgaClient>;
    };
    __audio?: { chunks: number; frames: number; peak: number };
    __clipWrites?: string[];
    __handle?: Awaited<ReturnType<typeof qemuBackend.boot>>;
    __containerWidget?: toolkit.Box;
    __qemuClipboardStage?: toolkit.Surface;
    __canvas?: HTMLCanvasElement | null;
    __machinesDownloadProof?: {
      downloads: number;
      cancels: number;
      views: ReturnType<typeof buildDownloadView>[];
      current?: ReturnType<typeof buildDownloadView>;
      win?: toolkit.Window;
    };
    __openMachinesDownloadProof?: () => Promise<void>;
    __retainedMachinesDownloadRoot?: Element | ShadowRoot | null;
    __nativeCheckOverlap?: ReturnType<typeof RadioTypes.mountNativeCheckOverlapContract>;
    __domCheckTransaction?: ReturnType<typeof RadioTypes.mountDomCheckTransactionFixture>;
    __domCheckFailure?: ReturnType<typeof RadioTypes.mountDomCheckTransactionFixture>;
    __shadowCheckScope?: ReturnType<typeof RadioTypes.mountShadowCheckScopeFixture>;
    __checkboxForm?: ReturnType<typeof RadioTypes.mountCheckboxFormContract>;
    __windowFocusContract?: {
      read(): { value: string; focused: boolean; rootInert: boolean; bodyInert: boolean };
      hide(): void;
      show(): void;
      minimize(): void;
      restore(): void;
      close(): void;
      reopen(): void;
      collapse(): void;
      expand(): void;
      hideAndReenter(): void;
      dispose(): void;
    };
    __sliderCorrelation?: ReturnType<typeof SliderTypes.mountDomSliderCorrelationFixture>;
    __initialRadios?: Window["__radios"];
    __canvasSliders?: Awaited<ReturnType<typeof canvas.mountCanvasSliderFixture>>;
    __sliderFailure?: {
      installKeyThrow(): void;
      state(): {
        native: string;
        gui: string | undefined;
        aria: string | null;
        errors: string[];
        events: string[];
        nativeEvents: { type: string; value: string; defaultPrevented: boolean }[];
      };
    };

    __canvasPointerCleanupReady?: boolean;
    __mountProgressMotion?: () => void;
    __progressMotion?: { environment: UiEnvironment; dispose(): void };
    __radialFixture?: { dispose(): void };
    __insetFixture?: { dispose(): void };
    __transforms?: ReturnType<typeof TransformFixture.transformFixture> & {
      reset(): void;
      clicked(): boolean;
      dispose(): void;
    };
    __rasterGlyph?: Awaited<ReturnType<typeof RasterFixture.mountRasterGlyph>>;
    __aliasBadge?: Awaited<ReturnType<typeof RasterFixture.mountBadgeGlyph>>;
    __sharedBadge?: Awaited<ReturnType<typeof RasterFixture.mountBadgeGlyph>>;
    __wheelScrollContract?: ReturnType<typeof ScrollFixture.mountWheelScrollContract>;
    __fixtureDomReady?: boolean;
    __retainedBeaconRoot?: Element | null;
    __filerProbe?: FilerProbe;
    __retainedClockCanvas?: HTMLCanvasElement;
    __retainedSearchField?: {
      query: reactive.Signal<string>;
      keys: SearchFieldKeySnapshot[];
      search: toolkit.SearchField;
      mounted: Awaited<ReturnType<typeof mountToolkitWindow<{ root: toolkit.Window }>>>;
    };
    __retainedTerminalInput?: number[];
    __retainedTerminalMount?: { dispose(): Promise<void> };
    __scriptPermissionReady?: Promise<void>;
    __scriptPermissionNeverReady?: Promise<void>;
    __scriptPermissionOnceGate?: ReturnType<typeof createScriptPermissionGate>;
    __scriptPermissionNeverGate?: ReturnType<typeof createScriptPermissionGate>;
    __scriptPermissionOnceResult?: Promise<{ allowed: boolean; code?: unknown }>;
    __scriptPermissionNeverResult?: Promise<{ allowed: boolean; code?: unknown }>;
    __yoreMenuProbe?: { actions: string[]; closes: number };
    __yorePopoverProbe?: { dismisses: number; disposes: number };
    __yorePopoverHandle?: unknown;
    __yoreWindowProbe?: toolkit.Window;
    __yoreDialogProbe?: { disposes: number; result: unknown };
    __yoreListboxProbe?: { activated: string[]; dismissed: number };
    __yoreListboxHandle?: unknown;
    __yoreLogOffDone?: boolean;
    __yoreSheetParent?: toolkit.Window;
    __yoreSheetResult?: unknown;
    __yoreClusterLead?: toolkit.Window;
    __yoreNativeGuest?: toolkit.Window;
    __e2e?: {
      vnet: typeof MeshVnet;
      addr: typeof MeshAddress;
      guest: ReturnType<typeof MeshGuest.makeGuest>;
      prefixText: string;
    };
    __butlerSettingsProof?: {
      calls: string[];
      views: ButlerSettingsHandle[];
      current?: ButlerSettingsHandle;
      win?: toolkit.Window;
    };
    __openButlerSettingsProof?: () => Promise<void>;
    __retainedButlerSettingsRoot?: Element | null;
    __pcE2E?: BrowserInspection;
    __retainedComposition?: {
      events: Record<"sheet" | "slide" | "viewer" | "menu", string[]>;
      sheet: Awaited<ReturnType<typeof mountToolkitWindow<ReturnType<typeof buildSheetView>>>>;
      slide: Awaited<ReturnType<typeof mountToolkitWindow<ReturnType<typeof buildSlideView>>>>;
      viewer: Awaited<ReturnType<typeof mountToolkitWindow<ReturnType<typeof buildViewerView>>>>;
      menu: Awaited<ReturnType<typeof mountToolkitWindow<{ root: toolkit.Window }>>>;
      apiIdentity: Record<string, boolean>;
      close(): Promise<void>;
    };
    __linux177?: {
      ready: boolean;
      error: string;
      text: string;
      send: ((text: string) => void) | null;
    };
    __linux177Action?: { done: boolean; error: string };
    __linux177SaveProgress?: {
      state: {
        sawSaving: boolean;
        sawByteProgress: boolean;
        sawReady: boolean;
        maxValue: number;
        maxTotal: number;
      };
      stop: () => void;
    };

    __meshPc?: {
      vnet: typeof MeshVnet;
      sockets: typeof MeshVnet & typeof MeshServices;
      addr: typeof MeshAddress;
      guest: ReturnType<typeof MeshGuest.makeGuest>;
      reach: typeof MeshReach;
      pubkey: string;
      mac: string;
    };
    __meshRelay?: (packet: number[]) => Promise<void>;
    __meshInbound?: (packet: number[]) => void;
    __meshTransport?: ReturnType<typeof MeshTransport.createOverlayTransport>;

    __taskbarStable?: { signature: string; since: number } | null;
    __fixtureMotionPreferences?: UiEnvironment["services"]["preferences"];
    __legacyRelease?: ReturnType<typeof retained.mountDomWindowLegacyReleaseContract>;
    __smokeRunText?: (form?: string | null) => string;
    __smokeDialogText?: () => string;
    __smokeCollectShadowText?: (node: Element | ShadowRoot) => string;
    __smokeDesignText?: () => string;
    __smokeCodeText?: (label: string) => string;
    __smokeFrames?: { paints: number; done: number; beforeDrag?: number };
    __timerCard?: ToolkitTypes.Window;
    __firstTimerCard?: ToolkitTypes.Window;
    __vmWin?: HTMLElement;
    __vmCanvas?: HTMLCanvasElement;
    __nativeRange?: NativeRangeContract;
    __buttonContract?: ReturnType<typeof retained.mountRetainedButtonContract>;
    __windowButtonLifecycle?: ReturnType<typeof retained.mountRetainedWindowButtonLifecycle>;
    __retainedTreeState?: {
      selections: string[];
      toggles: string[];
      contexts: string[];
      keys: string[];
      moves: string[];
    };
    __retainedTreeAlpha?: HTMLElement;
    __retainedTreeIdentity?: () => boolean;
    __retainedTreeDispose?: () => void;
    __retainedSplitState?: () => ReturnType<typeof retained.mountRetainedSplitViewContract>;
    __retainedSplitShowPixelB?: reactive.Signal<boolean>;
    __retainedSplitIdentity?: () => boolean;
    __retainedSplitDispose?: () => void;
    __retainedRailState?: () => ReturnType<typeof retained.mountRetainedRailFilterContract>;
    __retainedRailQuery?: reactive.Signal<string>;
    __retainedRailGames?: HTMLElement;
    __retainedRailInput?: HTMLInputElement;
    __retainedRailIdentity?: () => boolean;
    __retainedRailDispose?: () => void;
    __retainedReorderState?: { reorders: string[]; protectedPresses: number; drags: string[] };
    __retainedReorderAlpha?: HTMLElement;
    __retainedReorderIdentity?: () => boolean;
    __retainedReorderDispose?: () => void;
    __retainedIconGridState?: {
      selections: string[];
      opens: string[];
      contexts: string[];
      emptyContexts: string[];
      keys: string[];
    };
    __retainedIconGrid?: toolkit.IconGrid;
    __retainedIconGridMusic?: HTMLElement;
    __retainedIconGridIdentity?: () => boolean;
    __retainedIconGridDispose?: () => void;
    __retainedVirtualState?: { renders: number; disposals: number; presses: string[] };
    __retainedVirtualList?: toolkit.ListView;
    __retainedVirtualItems?: reactive.Signal<{ id: string; label: string }[]>;
    __retainedVirtualCaptured?: Element;
    __retainedVirtualPress?: (label: string) => string;
    __retainedVirtualCapture?: (label: string) => void;
    __retainedVirtualIdentity?: (label: string) => boolean;
    __retainedVirtualDispose?: () => void;
    __canvasFixtureFrame?: HTMLIFrameElement;
    __canvasFixtureHost?: CanvasFixtureHost;
    __canvasKeyboardOwner?: CanvasKeyboardOwner;
    __canvasCalc?: CanvasCalculator;
    __canvasPair?: CanvasCalculator[];
    __canvasSync?: Awaited<ReturnType<typeof canvas.mountCanvasSyncingGlyph>>;
    __sliders?: (
      | ReturnType<typeof SliderTypes.mountSliderFixture>
      | Awaited<ReturnType<typeof canvas.mountCanvasSliderFixture>>
    ) & {
      events?: string[];
      overlap?: string[];
      keys?: string[];
      touch?: string[];
      authored?: string[];
      canceled?: string[];
      stopped?: string[];
      lifecycle?: string[];
      dragEvents?: string[];
      nativeTrace?: { type: string; defaultPrevented: boolean; value: string }[];
    };
    __checkboxes?: (
      | Awaited<ReturnType<typeof CheckboxTypes.mountCheckboxFixture>>
      | Awaited<ReturnType<typeof canvas.mountCanvasCheckboxFixture>>
    ) & { captured?: boolean };
    __radios?: (
      | ReturnType<typeof RadioTypes.mountRadioFixture>
      | Awaited<ReturnType<typeof canvas.mountCanvasRadioFixture>>
    ) & { keyTrace?: { key: string; target: string | null; prevented: boolean }[] };
    __progress?:
      | ReturnType<typeof ProgressTypes.mountProgressFixture>
      | Awaited<ReturnType<typeof canvas.mountCanvasProgressFixture>>;
    __retainedDomModules?: {
      WidgetNode: typeof TestWidgetNode;
      DomWidgetRenderer: typeof DomWidgetRenderer;
      retainedWidgets: typeof toolkit & { accent: typeof toolkit.accentColor };
      reactive: typeof reactive;
    };
    __retainedDomContract?: typeof retained.runRetainedDomContract;
    __retainedTreeContract?: typeof retained.mountRetainedTreeContract;
    __retainedSplitContract?: typeof retained.mountRetainedSplitViewContract;
    __retainedRailContract?: typeof retained.mountRetainedRailFilterContract;
    __retainedReorderContract?: typeof retained.mountRetainedReorderContract;
    __retainedButtonContract?: typeof retained.mountRetainedButtonContract;
    __retainedIconGridContract?: typeof retained.mountRetainedIconGridContract;
    __retainedVirtualListContract?: typeof retained.mountRetainedVirtualListContract;
    __retainedWindowButtonLifecycle?: typeof retained.mountRetainedWindowButtonLifecycle;
  }
}
