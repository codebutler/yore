import { bindLifecycleHost } from "../sdk/platform/lifecycle.ts";
import { browserLifecycle, browserFontsReady } from "../sdk/platform/browser-lifecycle.ts";
import { bindFontsReady } from "../sdk/platform/fonts.ts";
import { bindNetworkHost } from "../sdk/platform/network-host.ts";
import { browserNetwork } from "../sdk/platform/browser-network.ts";
import { bindClipboardHost } from "../sdk/platform/clipboard.ts";
import { browserClipboard, observeBrowserClipboard } from "../sdk/platform/browser-clipboard.ts";
import { bindShellStateHost } from "../sdk/platform/shell-state.ts";
import { browserShellStateHost } from "../sdk/platform/browser-shell-state.ts";
import { bindWebDocumentHost } from "../sdk/platform/web-document-host.ts";
import { browserWebDocumentHost } from "../sdk/platform/browser-web-document-host.ts";
import { bindMobileHost } from "../sdk/platform/mobile.ts";
import { browserMobileHost } from "../sdk/platform/browser-mobile-host.ts";
import { bindFileHost } from "../sdk/platform/files.ts";
import { browserFileHost } from "../sdk/platform/browser-file-host.ts";
import { bindHostDirectoryHost } from "../sdk/platform/host-directory.ts";
import { browserHostDirectory } from "../sdk/platform/browser-host-directory.ts";
import { bindPageHost } from "../sdk/platform/lifecycle.ts";
import { browserPageHost } from "../sdk/platform/browser-page-host.ts";
import { bindCanvasImageHost } from "../sdk/platform/canvas.ts";
import { browserCanvasImageHost } from "../sdk/platform/browser-canvas-image-host.ts";
import { bindIdleSchedulerHost } from "../sdk/platform/scheduling.ts";
import { browserIdleScheduler } from "../sdk/platform/browser-scheduling.ts";
import { bindAudioEnvironmentHost } from "../sdk/platform/audio.ts";
import { browserAudioEnvironment } from "../sdk/platform/browser-audio-environment.ts";
import { bindGamepadHost } from "../sdk/platform/gamepads.ts";
import { browserGamepadHost } from "../sdk/platform/browser-gamepads.ts";
import { bindSpeechAudio } from "../sdk/platform/speech.ts";
import { createBrowserSpeechAudio } from "../sdk/platform/browser-speech.ts";
import { bindSystemInfoHost } from "../sdk/platform/system-info.ts";
import { browserSystemInfo } from "../sdk/platform/browser-system-info.ts";
import { bindImageScalingHost } from "../sdk/platform/blob.ts";
import { browserImageScaling } from "../sdk/platform/browser-image-scaling.ts";
import { bindPixelEncodingHost } from "../sdk/platform/pixel-encoding.ts";
import { browserPixelEncoding } from "../sdk/platform/browser-pixel-encoding.ts";
import { bindSerializationHost } from "../sdk/platform/serialization.ts";
import { browserSerialization } from "../sdk/platform/browser-serialization.ts";
import { bindDevHookHost } from "../sdk/platform/dev-hooks.ts";
import { browserDevHooks } from "../sdk/platform/browser-dev-hooks.ts";
export {
  installBrowserDesktopSheets,
  revealBrowserDesktopWhenFontsReady,
} from "../sdk/platform/browser-desktop-bootstrap.ts";
import { bindBrowserBootPresentation } from "../sdk/platform/browser-desktop-bootstrap.ts";



import { bindProgramDiscInstaller } from "../sdk/system/program/internal/disc-installer.ts";
import { packageDiscInstaller } from "../sdk/system/packages/internal/program-disc-installer.ts";

const unbindProgramDiscInstaller = bindProgramDiscInstaller(packageDiscInstaller);
const unbindLifecycle = bindLifecycleHost(browserLifecycle);
const unbindFonts = bindFontsReady(browserFontsReady);
const unbindNetwork = bindNetworkHost(browserNetwork);
const unbindClipboard = bindClipboardHost(browserClipboard);
const unbindShellState = bindShellStateHost(browserShellStateHost);
const unbindWebDocument = bindWebDocumentHost(browserWebDocumentHost);
const unbindMobile = bindMobileHost(browserMobileHost);
const unbindFile = bindFileHost(browserFileHost);
const unbindHostDirectory = bindHostDirectoryHost(browserHostDirectory);
const unbindPage = bindPageHost(browserPageHost);
const unbindCanvasImage = bindCanvasImageHost(browserCanvasImageHost);
const unbindIdleScheduler = bindIdleSchedulerHost(browserIdleScheduler);
const unbindAudioEnvironment = bindAudioEnvironmentHost(browserAudioEnvironment);
const unbindGamepads = bindGamepadHost(browserGamepadHost);
const unbindSpeechAudio = bindSpeechAudio(createBrowserSpeechAudio);
const unbindSystemInfo = bindSystemInfoHost(browserSystemInfo);
const unbindImageScaling = bindImageScalingHost(browserImageScaling);
const unbindPixelEncoding = bindPixelEncodingHost(browserPixelEncoding);
const unbindSerialization = bindSerializationHost(browserSerialization);
const unbindDevHooks = bindDevHookHost(browserDevHooks);
const unbindBootPresentation = bindBrowserBootPresentation();
const stopClipboard = observeBrowserClipboard();
export function releaseBrowserHost(): void {
  unbindProgramDiscInstaller();
  unbindLifecycle();
  unbindFonts();
  unbindNetwork();
  stopClipboard();
  unbindClipboard();
  unbindShellState();
  unbindWebDocument();
  unbindMobile();
  unbindFile();
  unbindHostDirectory();
  unbindPage();
  unbindCanvasImage();
  unbindIdleScheduler();
  unbindAudioEnvironment();
  unbindGamepads();
  unbindSpeechAudio();
  unbindSystemInfo();
  unbindImageScaling();
  unbindPixelEncoding();
  unbindSerialization();
  unbindDevHooks();
  unbindBootPresentation();
}
