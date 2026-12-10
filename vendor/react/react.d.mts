// Type sibling for react.mjs — hand-written, covering exactly entry.mjs.
//
// Not @types/react: its global.d.ts declares empty `HTMLElement`, `Event`,
// `Element`… interfaces so it compiles without lib.dom, which would make
// those names resolve in the no-DOM tsconfigs (apps/, sdk/gui) and quietly
// weaken the no-DOM gate. The host is YoreUI widgets, not the DOM, so the
// small surface below is all a program sees. Keep it in step with entry.mjs.

export type Key = string | number | bigint;

/** An element: what a component returns and JSX builds. */
export interface ReactElement {
  readonly type: unknown;
  readonly props: unknown;
  readonly key: string | null;
}

/** A portal (a reconciler's `createPortal`): children rendered elsewhere. */
export interface ReactPortal {
  readonly key: string | null;
  readonly children: ReactNode;
}

export type ReactNode =
  | ReactElement
  | ReactPortal
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | readonly ReactNode[];

export type FunctionComponent<P> = (props: P) => ReactNode;

export interface RefObject<T> {
  current: T;
}

export type Dispatch<A> = (value: A) => void;
export type SetStateAction<S> = S | ((previous: S) => S);
export type EffectCallback = () => void | (() => void);
export type DependencyList = readonly unknown[];

export interface Context<T> {
  readonly __contextValue?: T;
  /** `<Ctx.Provider value={…}>…</Ctx.Provider>`: the value below it. */
  readonly Provider: FunctionComponent<{ value: T; children?: ReactNode }>;
}

export function createElement<P>(
  type: FunctionComponent<P> | string | typeof Fragment,
  props: P | null,
  ...children: ReactNode[]
): ReactElement;
/** `<>…</>`: groups children without a widget of its own. */
export const Fragment: (props: { children?: ReactNode }) => ReactNode;
export function createContext<T>(defaultValue: T): Context<T>;
export function memo<P>(component: FunctionComponent<P>): FunctionComponent<P>;

export function useState<S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
export function useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S): [S, Dispatch<A>];
export function useEffect(effect: EffectCallback, deps?: DependencyList): void;
export function useLayoutEffect(effect: EffectCallback, deps?: DependencyList): void;
export function useMemo<T>(factory: () => T, deps: DependencyList): T;
// oxlint-disable-next-line typescript/no-unsafe-function-type -- React's own contract: any callback.
export function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: DependencyList): T;
export function useRef<T>(initial: T): RefObject<T>;
export function useContext<T>(context: Context<T>): T;
export const version: string;

// ── react-reconciler ──────────────────────────────────────────────────────

/** A fiber: opaque to a host. */
export interface OpaqueFiber {
  readonly __fiber: never;
}

/** A root container made by createContainer: opaque to a host. */
export interface OpaqueRoot {
  readonly __root: never;
}

export type EventPriority = number;
export const NoEventPriority: EventPriority;
export const DiscreteEventPriority: EventPriority;
export const DefaultEventPriority: EventPriority;
export const LegacyRoot: 0;
export const ConcurrentRoot: 1;

/**
 * The host config fields a mutation-mode, non-hydrating renderer supplies
 * (react-reconciler 0.34). Types are the renderer's own.
 */
export interface HostConfig<Type, Props, Container, Instance, TextInstance, HostContext> {
  rendererPackageName: string;
  rendererVersion: string;
  supportsMutation: true;
  supportsPersistence: false;
  supportsHydration: false;
  supportsMicrotasks: true;
  isPrimaryRenderer: boolean;
  noTimeout: -1;
  NotPendingTransition: null;
  HostTransitionContext: Context<null>;

  createInstance(type: Type, props: Props, root: Container, context: HostContext, fiber: OpaqueFiber): Instance;
  createTextInstance(text: string, root: Container, context: HostContext, fiber: OpaqueFiber): TextInstance;
  appendInitialChild(parent: Instance, child: Instance | TextInstance): void;
  finalizeInitialChildren(instance: Instance, type: Type, props: Props, context: HostContext): boolean;
  shouldSetTextContent(type: Type, props: Props): boolean;
  getRootHostContext(root: Container): HostContext;
  getChildHostContext(parent: HostContext, type: Type, root: Container): HostContext;
  getPublicInstance(instance: Instance | TextInstance): unknown;
  prepareForCommit(root: Container): null;
  resetAfterCommit(root: Container): void;
  preparePortalMount(root: Container): void;
  scheduleTimeout(fn: () => void, ms: number): number;
  cancelTimeout(id: number): void;
  scheduleMicrotask(fn: () => void): void;
  getCurrentUpdatePriority(): EventPriority;
  setCurrentUpdatePriority(priority: EventPriority): void;
  resolveUpdatePriority(): EventPriority;
  resolveEventType(): null;
  resolveEventTimeStamp(): number;
  shouldAttemptEagerTransition(): boolean;
  trackSchedulerEvent(): void;
  requestPostPaintCallback(fn: (time: number) => void): void;
  maySuspendCommit(type: Type, props: Props): boolean;
  maySuspendCommitOnUpdate(type: Type, oldProps: Props, newProps: Props): boolean;
  maySuspendCommitInSyncRender(type: Type, props: Props): boolean;
  preloadInstance(instance: Instance, type: Type, props: Props): boolean;
  startSuspendingCommit(): void;
  suspendInstance(instance: Instance, type: Type, props: Props): void;
  waitForCommitToBeReady(): null;
  getInstanceFromNode(node: never): null;
  beforeActiveInstanceBlur(): void;
  afterActiveInstanceBlur(): void;
  prepareScopeUpdate(): void;
  getInstanceFromScope(): null;
  detachDeletedInstance(instance: Instance): void;
  resetFormInstance(): void;

  appendChild(parent: Instance, child: Instance | TextInstance): void;
  appendChildToContainer(root: Container, child: Instance | TextInstance): void;
  insertBefore(parent: Instance, child: Instance | TextInstance, before: Instance | TextInstance): void;
  insertInContainerBefore(root: Container, child: Instance | TextInstance, before: Instance | TextInstance): void;
  removeChild(parent: Instance, child: Instance | TextInstance): void;
  removeChildFromContainer(root: Container, child: Instance | TextInstance): void;
  clearContainer(root: Container): void;
  commitTextUpdate(text: TextInstance, oldText: string, newText: string): void;
  commitUpdate(instance: Instance, type: Type, oldProps: Props, newProps: Props, fiber: OpaqueFiber): void;
  commitMount(instance: Instance, type: Type, props: Props, fiber: OpaqueFiber): void;
  resetTextContent(instance: Instance): void;
  hideInstance(instance: Instance): void;
  unhideInstance(instance: Instance, props: Props): void;
  hideTextInstance(text: TextInstance): void;
  unhideTextInstance(text: TextInstance, value: string): void;
}

export interface Reconciler<Container> {
  createContainer(
    container: Container,
    tag: 0 | 1,
    hydrationCallbacks: null,
    isStrictMode: boolean,
    concurrentUpdatesByDefault: null,
    identifierPrefix: string,
    onUncaughtError: (error: unknown) => void,
    onCaughtError: (error: unknown) => void,
    onRecoverableError: (error: unknown) => void,
    onDefaultTransitionIndicator: () => void,
  ): OpaqueRoot;
  updateContainer(element: ReactNode, root: OpaqueRoot, parent: null, callback: (() => void) | null): number;
  updateContainerSync(element: ReactNode, root: OpaqueRoot, parent: null, callback: (() => void) | null): number;
  flushSyncWork(): boolean;
  /** `children` rendered into `container` (another host container), as part
   *  of the tree that renders the portal. */
  createPortal(children: ReactNode, container: Container, implementation: null, key: string | null): ReactPortal;
}

// The JSX namespace TypeScript checks `h(…)` elements against (classic
// runtime, sdk/gui/react.ts's `h`), global as React's own types declare it.
// Every tag is a component: there are no lowercase (intrinsic) elements.
declare global {
  namespace JSX {
    type Element = ReactElement;
    // Any component may be a tag: its result is a ReactNode, not only an element.
    type ElementType = FunctionComponent<never>;
    interface IntrinsicElements {}
    interface IntrinsicAttributes {
      key?: Key;
    }
    interface ElementChildrenAttribute {
      children: unknown;
    }
  }
}

export function createReconciler<Type, Props, Container, Instance, TextInstance, HostContext>(
  config: HostConfig<Type, Props, Container, Instance, TextInstance, HostContext>,
): Reconciler<Container>;
