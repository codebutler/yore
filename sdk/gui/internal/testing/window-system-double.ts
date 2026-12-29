import type { WindowSystem } from "../widgets/window.ts";

function missing(name: keyof WindowSystem): () => never {
  return () => {
    throw new TypeError(`Window system fixture does not implement ${name}`);
  };
}

/** Missing fixture behavior fails on use; supplied methods keep their function identity. */
export function windowSystemDouble(overrides: Partial<WindowSystem>): WindowSystem {
  return {
    frameId: overrides.frameId ?? missing("frameId"),
    frameMounted: overrides.frameMounted ?? missing("frameMounted"),
    onFramePointerEvent: overrides.onFramePointerEvent ?? missing("onFramePointerEvent"),
    group: overrides.group ?? missing("group"),
    isGroupLead: overrides.isGroupLead ?? missing("isGroupLead"),
    showsInTaskbar: overrides.showsInTaskbar ?? missing("showsInTaskbar"),
    isAlwaysOnTop: overrides.isAlwaysOnTop ?? missing("isAlwaysOnTop"),
    isQuestion: overrides.isQuestion ?? (() => false),
    markQuestion: overrides.markQuestion ?? missing("markQuestion"),
    usesIndependentStack: overrides.usesIndependentStack ?? missing("usesIndependentStack"),
    isGroupDetached: overrides.isGroupDetached ?? missing("isGroupDetached"),
    isDocument: overrides.isDocument ?? missing("isDocument"),
    pressCloseBox: overrides.pressCloseBox ?? missing("pressCloseBox"),
    frameEdge: overrides.frameEdge ?? missing("frameEdge"),
    iconImage: overrides.iconImage ?? missing("iconImage"),
    iconPixels: overrides.iconPixels ?? missing("iconPixels"),
    isOnCurrentWorkspace: overrides.isOnCurrentWorkspace ?? missing("isOnCurrentWorkspace"),
    onLeave: overrides.onLeave ?? missing("onLeave"),
    claimPresentation: overrides.claimPresentation ?? missing("claimPresentation"),
    onDesktop: overrides.onDesktop ?? missing("onDesktop"),
    presentation: overrides.presentation ?? (() => "window"),
    setPresentation: overrides.setPresentation ?? (() => {}),
    initialFocusTarget: overrides.initialFocusTarget ?? (() => null),
    fireUnload: overrides.fireUnload ?? (() => {}),
    resetUnload: overrides.resetUnload ?? (() => {}),
    setVisibility: overrides.setVisibility ?? (() => {}),
    instanceKey: overrides.instanceKey ?? missing("instanceKey"),
    selectInputLead: overrides.selectInputLead ?? missing("selectInputLead"),
    notePointerActivation: overrides.notePointerActivation ?? missing("notePointerActivation"),
    releaseInputFocus: overrides.releaseInputFocus ?? missing("releaseInputFocus"),
    authoredGeometry: overrides.authoredGeometry ?? missing("authoredGeometry"),
    setFrameGeometry: overrides.setFrameGeometry ?? missing("setFrameGeometry"),
    beginTitleEdit: overrides.beginTitleEdit ?? missing("beginTitleEdit"),
    onFrameEvent: overrides.onFrameEvent ?? missing("onFrameEvent"),
    onFrameContextMenu: overrides.onFrameContextMenu ?? missing("onFrameContextMenu"),
    onFrameMenu: overrides.onFrameMenu ?? missing("onFrameMenu"),
    onToolbarMenu: overrides.onToolbarMenu ?? missing("onToolbarMenu"),
    toolbarDefaults: overrides.toolbarDefaults ?? missing("toolbarDefaults"),
    toolbarDeclaration: overrides.toolbarDeclaration ?? missing("toolbarDeclaration"),
    toolbarVisible: overrides.toolbarVisible ?? missing("toolbarVisible"),
    enableWorkerToolbar: overrides.enableWorkerToolbar ?? missing("enableWorkerToolbar"),
    syncWorkerToolbarContent:
      overrides.syncWorkerToolbarContent ?? missing("syncWorkerToolbarContent"),
    syncMirroredToolbarContent:
      overrides.syncMirroredToolbarContent ?? missing("syncMirroredToolbarContent"),
    bindWorkerChromeIntent: overrides.bindWorkerChromeIntent ?? missing("bindWorkerChromeIntent"),
    applyWorkerToolbarState:
      overrides.applyWorkerToolbarState ?? missing("applyWorkerToolbarState"),
    applyWorkerToolbar: overrides.applyWorkerToolbar ?? missing("applyWorkerToolbar"),
    removeWorkerToolbarItem:
      overrides.removeWorkerToolbarItem ?? missing("removeWorkerToolbarItem"),
    focusToolbar: overrides.focusToolbar ?? missing("focusToolbar"),
    canCollapse: overrides.canCollapse ?? missing("canCollapse"),
    setTiled: overrides.setTiled ?? missing("setTiled"),
    openCommandPalette: overrides.openCommandPalette ?? missing("openCommandPalette"),
    closeCommandPalette: overrides.closeCommandPalette ?? missing("closeCommandPalette"),
    commandPalette: overrides.commandPalette ?? missing("commandPalette"),
    addCommand: overrides.addCommand ?? missing("addCommand"),
    runCommandKeys: overrides.runCommandKeys ?? missing("runCommandKeys"),
    deliverKey: overrides.deliverKey ?? missing("deliverKey"),
    onPaletteOpening: overrides.onPaletteOpening ?? missing("onPaletteOpening"),
    blockTitlePress: overrides.blockTitlePress ?? missing("blockTitlePress"),
    setTitleIconProxy: overrides.setTitleIconProxy ?? missing("setTitleIconProxy"),
    refreshTitleIconExport: overrides.refreshTitleIconExport ?? missing("refreshTitleIconExport"),
    paletteList: overrides.paletteList ?? missing("paletteList"),
    paletteSearches: overrides.paletteSearches ?? missing("paletteSearches"),
    setPaletteSearches: overrides.setPaletteSearches ?? missing("setPaletteSearches"),
    watchFrameState: overrides.watchFrameState ?? missing("watchFrameState"),
    configure: overrides.configure ?? missing("configure"),
    prepareSheet: overrides.prepareSheet ?? missing("prepareSheet"),
    prepareModal:
      overrides.prepareModal ??
      (() => {
        throw new TypeError("Window system fixture does not implement prepareModal");
      }),
    opened: overrides.opened ?? missing("opened"),
    presented: overrides.presented ?? missing("presented"),
    setIconImage: overrides.setIconImage ?? missing("setIconImage"),
    frameState: overrides.frameState ?? missing("frameState"),
    frameStateRevision: overrides.frameStateRevision ?? missing("frameStateRevision"),
    applyFrameState: overrides.applyFrameState ?? missing("applyFrameState"),
    outOfSight: overrides.outOfSight ?? missing("outOfSight"),
    deferReveal: overrides.deferReveal ?? missing("deferReveal"),
    captureFrameTransition: overrides.captureFrameTransition ?? missing("captureFrameTransition"),
    reveal: overrides.reveal ?? missing("reveal"),
    toggleCollapse: overrides.toggleCollapse ?? missing("toggleCollapse"),
    setPacer: overrides.setPacer ?? missing("setPacer"),
    setDragClamp: overrides.setDragClamp ?? missing("setDragClamp"),
    setSnapToGrid: overrides.setSnapToGrid ?? missing("setSnapToGrid"),
    setCarried: overrides.setCarried ?? missing("setCarried"),
    beginDrag: overrides.beginDrag ?? missing("beginDrag"),
    settleGeometry: overrides.settleGeometry ?? missing("settleGeometry"),
  };
}
