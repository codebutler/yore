import {
  configureCoreCodeFont,
  configureCoreCodeSize,
  configureCoreMonoFont,
  configureCoreMonoSize,
} from "../sdk/platform/font-assets.ts";
import {
  codeFontId,
  codeFontSizePreference,
  monoFontId,
  monoFontSizePreference,
} from "../sdk/platform/mono-font-prefs.ts";

configureCoreMonoFont(monoFontId());
configureCoreCodeFont(codeFontId());
configureCoreMonoSize(monoFontSizePreference());
configureCoreCodeSize(codeFontSizePreference());
